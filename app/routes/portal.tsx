import { useState, useMemo } from "react";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { useLoaderData, useFetcher } from "react-router";
import prisma from "../db.server";
import { unauthenticated } from "../shopify.server";
import {
  getSmtpSetting,
  saveSmtpSetting,
  sendOrderEmail,
  testSmtpConnection,
  getEmailLogsForOrder,
} from "../services/email.server";
import {
  generateOrderEmailHtml,
  type SelectedOptionItem,
  type OrderEmailPayload,
  type SmtpConfig,
} from "../utils/emailTemplate";

export interface ProductNode {
  id: string;
  title: string;
  handle: string;
  status: "ACTIVE" | "ARCHIVED" | "DRAFT";
  description: string;
  totalInventory: number | null;
  featuredImage: {
    url: string;
    altText: string | null;
  } | null;
  variants: {
    edges: Array<{
      node: {
        id: string;
        title: string;
        price: string;
        sku: string | null;
        inventoryQuantity: number | null;
      };
    }>;
  };
  createdAt: string;
  updatedAt: string;
}

export interface UserError {
  field?: string[];
  message: string;
}

export interface CustomAttribute {
  key: string;
  value: string;
}

export interface LineItemNode {
  id: string;
  title: string;
  quantity: number;
  sku?: string | null;
  vendor?: string | null;
  image?: {
    url: string;
    altText: string | null;
  } | null;
  variant?: {
    id: string;
    sku: string | null;
    barcode: string | null;
    title: string | null;
  } | null;
  originalUnitPriceSet: {
    shopMoney: {
      amount: string;
      currencyCode: string;
    };
  };
  customAttributes: CustomAttribute[];
}

export interface OrderNode {
  id: string;
  name: string;
  createdAt: string;
  note: string | null;
  displayFinancialStatus: string | null;
  displayFulfillmentStatus: string | null;
  totalPriceSet: {
    shopMoney: {
      amount: string;
      currencyCode: string;
    };
  };
  totalTaxSet?: {
    shopMoney: {
      amount: string;
      currencyCode: string;
    };
  } | null;
  customer: {
    id: string;
    displayName: string;
    email: string | null;
    phone: string | null;
  } | null;
  lineItems: {
    edges: Array<{
      node: LineItemNode;
    }>;
  };
}

// ---------------------------------------------------------------------------
// 1. LOADER
// ---------------------------------------------------------------------------
export const loader = async ({ request }: LoaderFunctionArgs) => {
  const url = new URL(request.url);

  const sessions = await prisma.session.findMany({
    where: { isOnline: false },
    select: { shop: true },
  });

  const availableShops = Array.from(new Set(sessions.map((s) => s.shop)));
  const currentShop = url.searchParams.get("shop") || availableShops[0] || "rndsecond.myshopify.com";

  let products: ProductNode[] = [];
  let orders: OrderNode[] = [];
  let fetchError: string | null = null;

  if (currentShop) {
    try {
      const { admin } = await unauthenticated.admin(currentShop);

      // Fetch Products
      const prodResponse = await admin.graphql(
        `#graphql
          query getProducts {
            products(first: 50, reverse: true) {
              edges {
                node {
                  id
                  title
                  handle
                  status
                  description
                  totalInventory
                  featuredImage {
                    url
                    altText
                  }
                  variants(first: 10) {
                    edges {
                      node {
                        id
                        title
                        price
                        sku
                        inventoryQuantity
                      }
                    }
                  }
                  createdAt
                  updatedAt
                }
              }
            }
          }`,
      );
      const prodJson = await prodResponse.json();
      products = prodJson.data?.products?.edges?.map((e: { node: ProductNode }) => e.node) ?? [];

      // Fetch Orders
      const orderResponse = await admin.graphql(
        `#graphql
          query getOrders {
            orders(first: 50, reverse: true) {
              edges {
                node {
                  id
                  name
                  createdAt
                  note
                  displayFinancialStatus
                  displayFulfillmentStatus
                  totalPriceSet {
                    shopMoney {
                      amount
                      currencyCode
                    }
                  }
                  totalTaxSet {
                    shopMoney {
                      amount
                      currencyCode
                    }
                  }
                  customer {
                    id
                    displayName
                    email
                    phone
                  }
                  lineItems(first: 20) {
                    edges {
                      node {
                        id
                        title
                        quantity
                        sku
                        vendor
                        image {
                          url
                          altText
                        }
                        variant {
                          id
                          sku
                          barcode
                          title
                        }
                        originalUnitPriceSet {
                          shopMoney {
                            amount
                            currencyCode
                          }
                        }
                        customAttributes {
                          key
                          value
                        }
                      }
                    }
                  }
                }
              }
            }
          }`,
      );
      const orderJson = await orderResponse.json();
      orders = orderJson.data?.orders?.edges?.map((e: { node: OrderNode }) => e.node) ?? [];
    } catch (err: unknown) {
      const error = err as Error;
      fetchError = error.message || "Failed to fetch data from Shopify";
    }
  }

  const [smtpConfig, emailLogs] = await Promise.all([
    getSmtpSetting(currentShop),
    orders.length > 0 ? getEmailLogsForOrder(currentShop, orders[0].id) : [],
  ]);

  return {
    availableShops,
    currentShop,
    products,
    orders,
    smtpConfig,
    emailLogs,
    fetchError,
  };
};

// ---------------------------------------------------------------------------
// 2. ACTION
// ---------------------------------------------------------------------------
export const action = async ({ request }: ActionFunctionArgs) => {
  const formData = await request.formData();
  const shop = (formData.get("shop") as string) || "rndsecond.myshopify.com";
  const intent = formData.get("intent") as string;

  try {
    // --- SEND ORDER EMAIL ---
    if (intent === "send_order_email") {
      const orderId = formData.get("orderId") as string;
      const orderName = formData.get("orderName") as string;
      const orderCreatedAt = formData.get("orderCreatedAt") as string;
      const customerName = formData.get("customerName") as string;
      const customerEmail = formData.get("customerEmail") as string;
      const customerPhone = formData.get("customerPhone") as string;
      const customerNotes = formData.get("customerNotes") as string;
      const recipientEmail = formData.get("recipientEmail") as string;
      const ccEmail = formData.get("ccEmail") as string;
      const bccEmail = formData.get("bccEmail") as string;
      const subject = formData.get("subject") as string;
      const comments = formData.get("comments") as string;
      const sendProductDetails = formData.get("sendProductDetails") === "true";
      const sendWithImages = formData.get("sendWithImages") === "true";
      const sendWithSelectedOptions = formData.get("sendWithSelectedOptions") === "true";
      const itemsJson = formData.get("itemsJson") as string;

      let items: SelectedOptionItem[] = [];
      try {
        items = JSON.parse(itemsJson || "[]");
      } catch {
        items = [];
      }

      const payload: OrderEmailPayload = {
        orderId,
        orderName,
        orderCreatedAt,
        customerName,
        customerEmail,
        customerPhone,
        customerNotes,
        recipientEmail,
        ccEmail,
        bccEmail,
        subject,
        comments,
        sendProductDetails,
        sendWithImages,
        sendWithSelectedOptions,
        items,
      };

      const result = await sendOrderEmail(shop, payload);
      return {
        intent: "send_order_email",
        success: true,
        message: result.message,
      };
    }

    // --- SAVE SMTP ---
    if (intent === "save_smtp") {
      const host = (formData.get("host") as string) || "";
      const port = Number(formData.get("port")) || 587;
      const secure = formData.get("secure") === "true";
      const user = (formData.get("user") as string) || "";
      const password = (formData.get("password") as string) || "";
      const fromEmail = (formData.get("fromEmail") as string) || "";
      const fromName = (formData.get("fromName") as string) || "";
      const defaultCc = (formData.get("defaultCc") as string) || "";
      const defaultBcc = (formData.get("defaultBcc") as string) || "";
      const defaultSubject = (formData.get("defaultSubject") as string) || "";
      const defaultComments = (formData.get("defaultComments") as string) || "";

      await saveSmtpSetting(shop, {
        host,
        port,
        secure,
        user,
        password: password === "••••••••" ? undefined : password,
        fromEmail,
        fromName,
        defaultCc,
        defaultBcc,
        defaultSubject,
        defaultComments,
      });

      return {
        intent: "save_smtp",
        success: true,
        message: "SMTP configuration successfully saved!",
      };
    }

    // --- TEST SMTP ---
    if (intent === "test_smtp") {
      const host = (formData.get("host") as string) || "";
      const port = Number(formData.get("port")) || 587;
      const secure = formData.get("secure") === "true";
      const user = (formData.get("user") as string) || "";
      let password = (formData.get("password") as string) || "";
      const fromEmail = (formData.get("fromEmail") as string) || "";
      const fromName = (formData.get("fromName") as string) || "";
      const testRecipient = (formData.get("testRecipient") as string) || "";

      if (password === "••••••••" || !password) {
        const existing = await getSmtpSetting(shop);
        if (existing?.password) password = existing.password;
      }

      const config: SmtpConfig = {
        host,
        port,
        secure,
        user,
        password,
        fromEmail,
        fromName,
      };

      await testSmtpConnection(config, testRecipient);
      return {
        intent: "test_smtp",
        success: true,
        message: `Test email successfully dispatched to ${testRecipient}!`,
      };
    }

    const { admin } = await unauthenticated.admin(shop);

    // --- CREATE PRODUCT ---
    if (intent === "create") {
      const title = formData.get("title") as string;
      const description = formData.get("description") as string;
      const status = (formData.get("status") as string) || "ACTIVE";
      const price = formData.get("price") as string;

      const response = await admin.graphql(
        `#graphql
          mutation productCreate($product: ProductCreateInput!) {
            productCreate(product: $product) {
              product {
                id
                title
                handle
                status
                variants(first: 5) {
                  edges {
                    node {
                      id
                      price
                    }
                  }
                }
              }
              userErrors {
                field
                message
              }
            }
          }`,
        {
          variables: {
            product: {
              title,
              descriptionHtml: description ? `<p>${description}</p>` : undefined,
              status,
            },
          },
        },
      );

      const json = await response.json();
      const userErrors: UserError[] = json.data?.productCreate?.userErrors || [];
      const product = json.data?.productCreate?.product;

      if (product && price && userErrors.length === 0) {
        const variantId = product.variants?.edges[0]?.node?.id;
        if (variantId) {
          await admin.graphql(
            `#graphql
              mutation updatePrice($productId: ID!, $variants: [ProductVariantsBulkInput!]!) {
                productVariantsBulkUpdate(productId: $productId, variants: $variants) {
                  userErrors { field message }
                }
              }`,
            {
              variables: {
                productId: product.id,
                variants: [{ id: variantId, price }],
              },
            },
          );
        }
      }

      return {
        intent: "create",
        success: userErrors.length === 0 && !!product,
        errors: userErrors,
        message: userErrors.length === 0 ? "Product created directly in Shopify!" : "Failed to create product",
      };
    }

    // --- UPDATE PRODUCT ---
    if (intent === "update") {
      const id = formData.get("id") as string;
      const title = formData.get("title") as string;
      const handle = formData.get("handle") as string;
      const description = formData.get("description") as string;
      const status = formData.get("status") as string;
      const price = formData.get("price") as string;
      const variantId = formData.get("variantId") as string;

      const response = await admin.graphql(
        `#graphql
          mutation productUpdate($product: ProductUpdateInput!) {
            productUpdate(product: $product) {
              product {
                id
                title
                handle
                status
              }
              userErrors {
                field
                message
              }
            }
          }`,
        {
          variables: {
            product: {
              id,
              title,
              handle: handle || undefined,
              descriptionHtml: description !== undefined ? `<p>${description}</p>` : undefined,
              status,
            },
          },
        },
      );

      const json = await response.json();
      const userErrors: UserError[] = json.data?.productUpdate?.userErrors || [];

      if (variantId && price && userErrors.length === 0) {
        await admin.graphql(
          `#graphql
            mutation updatePrice($productId: ID!, $variants: [ProductVariantsBulkInput!]!) {
              productVariantsBulkUpdate(productId: $productId, variants: $variants) {
                userErrors { field message }
              }
            }`,
          {
            variables: {
              productId: id,
              variants: [{ id: variantId, price }],
            },
          },
        );
      }

      return {
        intent: "update",
        success: userErrors.length === 0,
        errors: userErrors,
        message: userErrors.length === 0 ? "Product updated in Shopify!" : "Update failed",
      };
    }

    // --- ARCHIVE PRODUCT ---
    if (intent === "archive") {
      const id = formData.get("id") as string;
      const response = await admin.graphql(
        `#graphql
          mutation archiveProduct($product: ProductUpdateInput!) {
            productUpdate(product: $product) {
              product { id status }
              userErrors { field message }
            }
          }`,
        {
          variables: { product: { id, status: "ARCHIVED" } },
        },
      );

      const json = await response.json();
      const userErrors: UserError[] = json.data?.productUpdate?.userErrors || [];

      return {
        intent: "archive",
        success: userErrors.length === 0,
        errors: userErrors,
        message: userErrors.length === 0 ? "Product archived in Shopify!" : "Archive failed",
      };
    }

    return { intent: "unknown", success: false, errors: [{ field: [], message: "Invalid intent" }] };
  } catch (err: unknown) {
    const error = err as Error;
    return {
      intent,
      success: false,
      errors: [{ field: [], message: error.message || "Server error" }],
      message: error.message || "Server error",
    };
  }
};

// ---------------------------------------------------------------------------
// 3. STANDALONE PORTAL USER INTERFACE
// ---------------------------------------------------------------------------
export default function StandalonePortalPage() {
  const { availableShops, currentShop, products, orders, smtpConfig, fetchError } = useLoaderData<typeof loader>();
  const fetcher = useFetcher<typeof action>();

  const [activeTab, setActiveTab] = useState<"products" | "orders" | "smtp">("orders");
  const [selectedProductId, setSelectedProductId] = useState<string | null>(
    products.length > 0 ? products[0].id : null,
  );
  const [selectedOrderId, setSelectedOrderId] = useState<string | null>(
    orders.length > 0 ? orders[0].id : null,
  );
  const [modalMode, setModalMode] = useState<"create" | "edit" | null>(null);

  // Form fields for Products
  const [title, setTitle] = useState("");
  const [handle, setHandle] = useState("");
  const [description, setDescription] = useState("");
  const [status, setStatus] = useState("ACTIVE");
  const [price, setPrice] = useState("29.99");
  const [variantId, setVariantId] = useState("");

  // SMTP Settings State
  const [smtpHost, setSmtpHost] = useState(smtpConfig?.host || "smtp.gmail.com");
  const [smtpPort, setSmtpPort] = useState(smtpConfig?.port?.toString() || "587");
  const [smtpSecure, setSmtpSecure] = useState(smtpConfig?.secure || false);
  const [smtpUser, setSmtpUser] = useState(smtpConfig?.user || "");
  const [smtpPassword, setSmtpPassword] = useState(smtpConfig?.password ? "••••••••" : "");
  const [smtpFromEmail, setSmtpFromEmail] = useState(smtpConfig?.fromEmail || "");
  const [smtpFromName, setSmtpFromName] = useState(smtpConfig?.fromName || "Fashion Orders");
  const [smtpDefaultCc, setSmtpDefaultCc] = useState(smtpConfig?.defaultCc || "trupti@anbazaar.com");
  const [smtpDefaultBcc, setSmtpDefaultBcc] = useState(smtpConfig?.defaultBcc || "");
  const [smtpDefaultSubject, setSmtpDefaultSubject] = useState(
    smtpConfig?.defaultSubject || "Order Specification - {order_name}",
  );
  const [smtpDefaultComments, setSmtpDefaultComments] = useState(smtpConfig?.defaultComments || "");
  const [testRecipient, setTestRecipient] = useState(smtpConfig?.user || "");

  // Order Send to Manufacturer States
  const selectedProduct = products.find((p) => p.id === selectedProductId) || products[0];
  const selectedOrder = orders.find((o) => o.id === selectedOrderId) || orders[0];

  const [comments, setComments] = useState(smtpConfig?.defaultComments || "");
  const [recipientEmail, setRecipientEmail] = useState(selectedOrder?.customer?.email || smtpConfig?.user || "");
  const [ccOption, setCcOption] = useState(smtpConfig?.defaultCc || "NF : trupti@anbazaar.com");
  const [bccEmail, setBccEmail] = useState(smtpConfig?.defaultBcc || "");
  const [sendProductDetails, setSendProductDetails] = useState(true);
  const [sendWithImages, setSendWithImages] = useState(true);
  const [sendWithSelectedOptions, setSendWithSelectedOptions] = useState(true);
  const [previewModalOpen, setPreviewModalOpen] = useState(false);

  // Line item & sub-attribute checkboxes
  const [selectedItemIds, setSelectedItemIds] = useState<Record<string, boolean>>({});
  const [selectedAttributesMap, setSelectedAttributesMap] = useState<Record<string, Record<number, boolean>>>({});

  const lineItemsList = useMemo(() => {
    return selectedOrder?.lineItems?.edges?.map((e) => e.node) ?? [];
  }, [selectedOrder]);

  useMemo(() => {
    if (!selectedOrder) return;
    const initialItemMap: Record<string, boolean> = {};
    const initialAttrMap: Record<string, Record<number, boolean>> = {};

    selectedOrder.lineItems.edges.forEach((edge) => {
      const item = edge.node;
      initialItemMap[item.id] = true;
      initialAttrMap[item.id] = {};
      if (item.customAttributes && item.customAttributes.length > 0) {
        item.customAttributes.forEach((_, idx) => {
          initialAttrMap[item.id][idx] = true;
        });
      }
    });

    setSelectedItemIds(initialItemMap);
    setSelectedAttributesMap(initialAttrMap);
    if (selectedOrder.customer?.email) {
      setRecipientEmail(selectedOrder.customer.email);
    }
  }, [selectedOrder]);

  const computedSubject = useMemo(() => {
    const template = smtpConfig?.defaultSubject || "Order Specification - {order_name}";
    return template.replace("{order_name}", selectedOrder ? selectedOrder.name : "");
  }, [smtpConfig, selectedOrder]);

  const preparedSelectedItems = useMemo((): SelectedOptionItem[] => {
    if (!selectedOrder) return [];

    return lineItemsList
      .filter((item) => selectedItemIds[item.id] !== false)
      .map((item) => {
        const itemAttrMap = selectedAttributesMap[item.id] || {};
        const chosenAttrs = (item.customAttributes || []).filter((_, idx) => {
          return itemAttrMap[idx] !== false;
        });

        const unitPrice = item.originalUnitPriceSet?.shopMoney?.amount || "0.00";
        const curr = item.originalUnitPriceSet?.shopMoney?.currencyCode || "USD";
        const totalPrice = (Number(unitPrice) * item.quantity).toFixed(2);

        return {
          id: item.id,
          title: item.title,
          sku: item.sku || item.variant?.sku || "N/A",
          vendor: item.vendor || "SS",
          vendorCatalogCode: item.variant?.barcode || "MWD" + item.id.replace(/\D/g, "").slice(-4),
          imageUrl: item.image?.url || null,
          status: selectedOrder.displayFulfillmentStatus || "Delivered",
          quantity: item.quantity,
          tax: selectedOrder.totalTaxSet?.shopMoney?.amount ? `$${selectedOrder.totalTaxSet.shopMoney.amount}` : "$0.00",
          price: `$${unitPrice}`,
          total: `$${totalPrice} ${curr}`,
          selectedAttributes: chosenAttrs,
        };
      });
  }, [selectedOrder, lineItemsList, selectedItemIds, selectedAttributesMap]);

  const previewHtml = useMemo(() => {
    if (!selectedOrder) return "";
    return generateOrderEmailHtml(
      {
        orderId: selectedOrder.id,
        orderName: selectedOrder.name,
        orderCreatedAt: selectedOrder.createdAt,
        customerName: selectedOrder.customer?.displayName || "Guest",
        customerEmail: selectedOrder.customer?.email,
        customerPhone: selectedOrder.customer?.phone,
        customerNotes: selectedOrder.note,
        recipientEmail: recipientEmail || "recipient@example.com",
        ccEmail: ccOption,
        bccEmail,
        subject: computedSubject,
        comments,
        sendProductDetails,
        sendWithImages,
        sendWithSelectedOptions,
        items: preparedSelectedItems,
      },
      currentShop,
    );
  }, [
    selectedOrder,
    recipientEmail,
    ccOption,
    bccEmail,
    computedSubject,
    comments,
    sendProductDetails,
    sendWithImages,
    sendWithSelectedOptions,
    preparedSelectedItems,
    currentShop,
  ]);

  const isSubmitting = fetcher.state !== "idle";

  const openCreateModal = () => {
    setTitle("");
    setHandle("");
    setDescription("");
    setStatus("ACTIVE");
    setPrice("29.99");
    setVariantId("");
    setModalMode("create");
  };

  const openEditModal = (p: ProductNode) => {
    setTitle(p.title);
    setHandle(p.handle);
    setDescription(p.description || "");
    setStatus(p.status);
    const firstVariant = p.variants?.edges[0]?.node;
    setPrice(firstVariant?.price || "0.00");
    setVariantId(firstVariant?.id || "");
    setModalMode("edit");
  };

  const handleCreateSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    fetcher.submit(
      { intent: "create", shop: currentShop, title, description, status, price },
      { method: "POST" },
    );
    setModalMode(null);
  };

  const handleEditSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedProduct) return;
    fetcher.submit(
      { intent: "update", shop: currentShop, id: selectedProduct.id, title, handle, description, status, price, variantId },
      { method: "POST" },
    );
    setModalMode(null);
  };

  const handleArchive = (productId: string) => {
    if (confirm("Archive this product directly in Shopify?")) {
      fetcher.submit({ intent: "archive", shop: currentShop, id: productId }, { method: "POST" });
    }
  };

  const handleSendOrderEmail = (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedOrder) return;
    fetcher.submit(
      {
        intent: "send_order_email",
        shop: currentShop,
        orderId: selectedOrder.id,
        orderName: selectedOrder.name,
        orderCreatedAt: selectedOrder.createdAt,
        customerName: selectedOrder.customer?.displayName || "Guest Checkout",
        customerEmail: selectedOrder.customer?.email || "",
        customerPhone: selectedOrder.customer?.phone || "",
        customerNotes: selectedOrder.note || "",
        recipientEmail,
        ccEmail: ccOption,
        bccEmail,
        subject: computedSubject,
        comments,
        sendProductDetails: sendProductDetails.toString(),
        sendWithImages: sendWithImages.toString(),
        sendWithSelectedOptions: sendWithSelectedOptions.toString(),
        itemsJson: JSON.stringify(preparedSelectedItems),
      },
      { method: "POST" },
    );
  };

  const handleSaveSmtp = (e: React.FormEvent) => {
    e.preventDefault();
    fetcher.submit(
      {
        intent: "save_smtp",
        shop: currentShop,
        host: smtpHost,
        port: smtpPort,
        secure: smtpSecure.toString(),
        user: smtpUser,
        password: smtpPassword,
        fromEmail: smtpFromEmail,
        fromName: smtpFromName,
        defaultCc: smtpDefaultCc,
        defaultBcc: smtpDefaultBcc,
        defaultSubject: smtpDefaultSubject,
        defaultComments: smtpDefaultComments,
      },
      { method: "POST" },
    );
  };

  const handleTestSmtp = () => {
    if (!testRecipient) {
      alert("Please enter a test recipient email.");
      return;
    }
    fetcher.submit(
      {
        intent: "test_smtp",
        shop: currentShop,
        host: smtpHost,
        port: smtpPort,
        secure: smtpSecure.toString(),
        user: smtpUser,
        password: smtpPassword,
        fromEmail: smtpFromEmail,
        fromName: smtpFromName,
        testRecipient,
      },
      { method: "POST" },
    );
  };

  return (
    <div style={{ fontFamily: "Inter, system-ui, -apple-system, sans-serif", backgroundColor: "#f8fafc", minHeight: "100vh", color: "#0f172a" }}>
      
      {/* Top Header */}
      <header style={{ backgroundColor: "#0f172a", color: "#ffffff", padding: "16px 32px", display: "flex", justifyContent: "space-between", alignItems: "center", boxShadow: "0 2px 4px rgba(0,0,0,0.1)" }}>
        <div style={{ display: "flex", alignItems: "center", gap: "16px" }}>
          <div style={{ width: "36px", height: "36px", backgroundColor: "#3b82f6", borderRadius: "8px", display: "flex", alignItems: "center", justifyContent: "center", fontWeight: "bold", fontSize: "18px" }}>
            ⚡
          </div>
          <div>
            <h1 style={{ fontSize: "18px", fontWeight: 700, margin: 0 }}>External Portal & Manufacturer Dispatch</h1>
            <p style={{ fontSize: "12px", color: "#94a3b8", margin: "2px 0 0 0" }}>
              Independent Portal • Order Dispatch & SMTP Settings
            </p>
          </div>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
          {availableShops.length > 1 ? (
            <select
              value={currentShop}
              onChange={(e) => {
                window.location.href = `/portal?shop=${e.target.value}`;
              }}
              style={{ backgroundColor: "#1e293b", color: "#ffffff", padding: "6px 12px", borderRadius: "20px", border: "1px solid #334155", fontSize: "13px", cursor: "pointer" }}
            >
              {availableShops.map((shop) => (
                <option key={shop} value={shop}>{shop}</option>
              ))}
            </select>
          ) : (
            <div style={{ fontSize: "13px", backgroundColor: "#1e293b", padding: "6px 14px", borderRadius: "20px", border: "1px solid #334155" }}>
              <span style={{ color: "#10b981", marginRight: "6px" }}>●</span>
              Connected: <strong>{currentShop}</strong>
            </div>
          )}
        </div>
      </header>

      {/* Main Content */}
      <main style={{ maxWidth: "1280px", margin: "32px auto", padding: "0 24px" }}>
        
        {/* Feedback Alert */}
        {fetcher.data?.message && (
          <div style={{ padding: "12px 16px", borderRadius: "8px", backgroundColor: fetcher.data.success ? "#f0fdf4" : "#fef2f2", border: `1px solid ${fetcher.data.success ? "#bbf7d0" : "#fecaca"}`, color: fetcher.data.success ? "#15803d" : "#b91c1c", marginBottom: "20px", fontWeight: 600 }}>
            {fetcher.data.success ? "✓ " : "⚠️ "} {fetcher.data.message}
          </div>
        )}

        {fetchError && (
          <div style={{ backgroundColor: "#fef2f2", border: "1px solid #fecaca", color: "#b91c1c", padding: "12px 16px", borderRadius: "8px", marginBottom: "20px" }}>
            <strong>Connection Error:</strong> {fetchError}
          </div>
        )}

        {/* Tab Navigation */}
        <div style={{ display: "flex", gap: "8px", marginBottom: "24px" }}>
          <button
            type="button"
            onClick={() => setActiveTab("orders")}
            style={{
              padding: "10px 20px",
              borderRadius: "8px",
              border: "none",
              backgroundColor: activeTab === "orders" ? "#2563eb" : "#e2e8f0",
              color: activeTab === "orders" ? "#ffffff" : "#475569",
              fontWeight: 700,
              fontSize: "14px",
              cursor: "pointer",
            }}
          >
            📑 Orders & Send to Manufacturer ({orders.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("products")}
            style={{
              padding: "10px 20px",
              borderRadius: "8px",
              border: "none",
              backgroundColor: activeTab === "products" ? "#2563eb" : "#e2e8f0",
              color: activeTab === "products" ? "#ffffff" : "#475569",
              fontWeight: 700,
              fontSize: "14px",
              cursor: "pointer",
            }}
          >
            📦 Products ({products.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("smtp")}
            style={{
              padding: "10px 20px",
              borderRadius: "8px",
              border: "none",
              backgroundColor: activeTab === "smtp" ? "#2563eb" : "#e2e8f0",
              color: activeTab === "smtp" ? "#ffffff" : "#475569",
              fontWeight: 700,
              fontSize: "14px",
              cursor: "pointer",
            }}
          >
            ⚙️ SMTP Mail Settings
          </button>
        </div>

        {/* ----------------- TAB: ORDERS ----------------- */}
        {activeTab === "orders" && (
          <div style={{ display: "grid", gridTemplateColumns: "320px 1fr", gap: "24px", alignItems: "start" }}>
            
            {/* Orders Sidebar */}
            <div style={{ backgroundColor: "#ffffff", borderRadius: "10px", border: "1px solid #e2e8f0", padding: "16px", boxShadow: "0 1px 3px rgba(0,0,0,0.05)" }}>
              <h3 style={{ fontSize: "14px", fontWeight: 700, margin: "0 0 12px 0", color: "#334155", textTransform: "uppercase" }}>Orders ({orders.length})</h3>
              <div style={{ display: "flex", flexDirection: "column", gap: "8px", maxHeight: "75vh", overflowY: "auto" }}>
                {orders.map((o) => {
                  const isSel = o.id === selectedOrderId;
                  const hasCustom = o.lineItems.edges.some((it) => it.node.customAttributes && it.node.customAttributes.length > 0);
                  return (
                    <button
                      type="button"
                      key={o.id}
                      onClick={() => setSelectedOrderId(o.id)}
                      style={{
                        display: "block",
                        width: "100%",
                        textAlign: "left",
                        padding: "12px",
                        borderRadius: "8px",
                        border: isSel ? "2px solid #2563eb" : "1px solid #e2e8f0",
                        backgroundColor: isSel ? "#eff6ff" : "#ffffff",
                        cursor: "pointer",
                        fontFamily: "inherit",
                      }}
                    >
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                        <strong style={{ fontSize: "14px", color: "#0f172a" }}>{o.name}</strong>
                        {hasCustom && <span style={{ fontSize: "10px", padding: "2px 6px", borderRadius: "4px", backgroundColor: "#dbeafe", color: "#1e40af", fontWeight: 700 }}>📐 Custom</span>}
                      </div>
                      <div style={{ fontSize: "12px", color: "#64748b", marginTop: "4px" }}>{o.customer?.displayName || "Guest"}</div>
                      <div style={{ fontSize: "11px", color: "#94a3b8", marginTop: "4px" }}>${o.totalPriceSet.shopMoney.amount} • {new Date(o.createdAt).toLocaleDateString()}</div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Order Workspace: Send to Manufacturer */}
            {selectedOrder ? (
              <div style={{ backgroundColor: "#ffffff", borderRadius: "10px", border: "1px solid #e2e8f0", padding: "24px", boxShadow: "0 1px 3px rgba(0,0,0,0.05)" }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "16px", borderBottom: "1px solid #e2e8f0", paddingBottom: "12px" }}>
                  <h2 style={{ fontSize: "20px", fontWeight: 700, margin: 0, color: "#0f172a" }}>
                    Send to Manufacturer: {selectedOrder.name}
                  </h2>
                  <div style={{ display: "flex", gap: "10px" }}>
                    <button
                      type="button"
                      onClick={() => setPreviewModalOpen(true)}
                      style={{ padding: "8px 16px", borderRadius: "6px", border: "1px solid #cbd5e1", backgroundColor: "#ffffff", fontWeight: 600, fontSize: "13px", cursor: "pointer" }}
                    >
                      👁️ Preview HTML Email
                    </button>
                    <button
                      type="button"
                      onClick={handleSendOrderEmail}
                      disabled={isSubmitting}
                      style={{ padding: "8px 20px", borderRadius: "6px", border: "none", backgroundColor: "#2563eb", color: "#ffffff", fontWeight: 600, fontSize: "13px", cursor: isSubmitting ? "not-allowed" : "pointer" }}
                    >
                      {isSubmitting ? "Dispatching..." : "✉️ Send Email"}
                    </button>
                  </div>
                </div>

                {/* Form Fields matching screenshot */}
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "16px", marginBottom: "16px" }}>
                  <div>
                    <label style={{ fontSize: "13px", fontWeight: 600, display: "block", marginBottom: "6px" }}>Recipient (To):</label>
                    <input
                      type="email"
                      value={recipientEmail}
                      onChange={(e) => setRecipientEmail(e.target.value)}
                      placeholder="recipient@example.com"
                      style={{ width: "100%", padding: "8px 12px", borderRadius: "6px", border: "1px solid #cbd5e1", boxSizing: "border-box" }}
                    />
                  </div>
                  <div style={{ display: "flex", gap: "10px" }}>
                    <div style={{ flex: 1 }}>
                      <label style={{ fontSize: "13px", fontWeight: 600, display: "block", marginBottom: "6px" }}>CC to:</label>
                      <input
                        type="text"
                        value={ccOption}
                        onChange={(e) => setCcOption(e.target.value)}
                        placeholder="NF : trupti@anbazaar.com"
                        style={{ width: "100%", padding: "8px 12px", borderRadius: "6px", border: "1px solid #cbd5e1", boxSizing: "border-box" }}
                      />
                    </div>
                    <div style={{ flex: 1 }}>
                      <label style={{ fontSize: "13px", fontWeight: 600, display: "block", marginBottom: "6px" }}>BCC to:</label>
                      <input
                        type="text"
                        value={bccEmail}
                        onChange={(e) => setBccEmail(e.target.value)}
                        placeholder="archive@store.com"
                        style={{ width: "100%", padding: "8px 12px", borderRadius: "6px", border: "1px solid #cbd5e1", boxSizing: "border-box" }}
                      />
                    </div>
                  </div>
                </div>

                <div style={{ marginBottom: "16px" }}>
                  <label style={{ fontSize: "13px", fontWeight: 600, display: "block", marginBottom: "6px" }}>Comments:</label>
                  <textarea
                    rows={3}
                    value={comments}
                    onChange={(e) => setComments(e.target.value)}
                    placeholder="Enter instructions for manufacturer..."
                    style={{ width: "100%", padding: "10px 12px", borderRadius: "6px", border: "1px solid #cbd5e1", fontFamily: "inherit", boxSizing: "border-box" }}
                  />
                </div>

                {/* Radios */}
                <div style={{ display: "flex", flexDirection: "column", gap: "6px", marginBottom: "20px", fontSize: "13px" }}>
                  <div style={{ display: "flex", gap: "20px", alignItems: "center" }}>
                    <span style={{ width: "320px", fontWeight: 500 }}>Send Product Details:</span>
                    <label style={{ display: "flex", alignItems: "center", gap: "4px" }}>
                      <input type="radio" checked={sendProductDetails} onChange={() => setSendProductDetails(true)} /> Yes
                    </label>
                    <label style={{ display: "flex", alignItems: "center", gap: "4px" }}>
                      <input type="radio" checked={!sendProductDetails} onChange={() => setSendProductDetails(false)} /> No
                    </label>
                  </div>
                  <div style={{ display: "flex", gap: "20px", alignItems: "center" }}>
                    <span style={{ width: "320px", fontWeight: 500 }}>Send Products Details with Images:</span>
                    <label style={{ display: "flex", alignItems: "center", gap: "4px" }}>
                      <input type="radio" checked={sendWithImages} onChange={() => setSendWithImages(true)} /> Yes
                    </label>
                    <label style={{ display: "flex", alignItems: "center", gap: "4px" }}>
                      <input type="radio" checked={!sendWithImages} onChange={() => setSendWithImages(false)} /> No
                    </label>
                  </div>
                  <div style={{ display: "flex", gap: "20px", alignItems: "center" }}>
                    <span style={{ width: "320px", fontWeight: 500 }}>Send Product Details with Selected Options:</span>
                    <label style={{ display: "flex", alignItems: "center", gap: "4px" }}>
                      <input type="radio" checked={sendWithSelectedOptions} onChange={() => setSendWithSelectedOptions(true)} /> Yes
                    </label>
                    <label style={{ display: "flex", alignItems: "center", gap: "4px" }}>
                      <input type="radio" checked={!sendWithSelectedOptions} onChange={() => setSendWithSelectedOptions(false)} /> No
                    </label>
                  </div>
                </div>

                <div style={{ marginBottom: "20px" }}>
                  <h4 style={{ fontSize: "13px", fontWeight: 700, margin: "0 0 6px 0" }}>Customer Notes:</h4>
                  <div style={{ padding: "8px 12px", backgroundColor: "#f8fafc", borderRadius: "6px", border: "1px solid #e2e8f0", fontSize: "13px" }}>
                    {selectedOrder.note || "No customer notes recorded on this order."}
                  </div>
                </div>

                {/* Table with sub-checkboxes */}
                <div style={{ overflowX: "auto" }}>
                  <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "13px" }}>
                    <thead>
                      <tr style={{ borderBottom: "2px solid #cbd5e1", color: "#475569", textTransform: "uppercase", fontSize: "11px" }}>
                        <th style={{ padding: "8px", textAlign: "left", width: "45%" }}>Product</th>
                        <th style={{ padding: "8px", textAlign: "left" }}>Mfg Name</th>
                        <th style={{ padding: "8px", textAlign: "left" }}>Mfg Code</th>
                        <th style={{ padding: "8px", textAlign: "left" }}>Int. Status</th>
                        <th style={{ padding: "8px", textAlign: "center" }}>Qty</th>
                        <th style={{ padding: "8px", textAlign: "right" }}>Price</th>
                        <th style={{ padding: "8px", textAlign: "right" }}>Total</th>
                      </tr>
                    </thead>
                    <tbody>
                      {lineItemsList.map((item) => {
                        const isChecked = selectedItemIds[item.id] !== false;
                        const itemAttrMap = selectedAttributesMap[item.id] || {};
                        const unitPrice = item.originalUnitPriceSet?.shopMoney?.amount || "0.00";
                        const totalPrice = (Number(unitPrice) * item.quantity).toFixed(2);

                        return (
                          <tr key={item.id} style={{ borderBottom: "1px solid #e2e8f0", verticalAlign: "top" }}>
                            <td style={{ padding: "10px 8px" }}>
                              <div style={{ display: "flex", alignItems: "flex-start", gap: "8px" }}>
                                <input
                                  type="checkbox"
                                  checked={isChecked}
                                  onChange={() =>
                                    setSelectedItemIds((prev) => ({ ...prev, [item.id]: !prev[item.id] }))
                                  }
                                  style={{ marginTop: "3px" }}
                                />
                                <div>
                                  <strong>{item.title}</strong>
                                  {item.customAttributes && item.customAttributes.length > 0 && (
                                    <div style={{ marginTop: "6px", display: "flex", flexDirection: "column", gap: "4px" }}>
                                      {item.customAttributes.map((attr, idx) => {
                                        const isAttrChecked = itemAttrMap[idx] !== false;
                                        return (
                                          <label key={idx} style={{ display: "flex", alignItems: "center", gap: "6px", fontSize: "12px", color: isAttrChecked ? "#1e293b" : "#94a3b8", cursor: "pointer" }}>
                                            <input
                                              type="checkbox"
                                              checked={isAttrChecked}
                                              disabled={!isChecked}
                                              onChange={() => {
                                                setSelectedAttributesMap((prev) => ({
                                                  ...prev,
                                                  [item.id]: {
                                                    ...(prev[item.id] || {}),
                                                    [idx]: !isAttrChecked,
                                                  },
                                                }));
                                              }}
                                            />
                                            <span><strong>{attr.key}:</strong> {attr.value}</span>
                                          </label>
                                        );
                                      })}
                                    </div>
                                  )}
                                </div>
                              </div>
                            </td>
                            <td style={{ padding: "10px 8px" }}>{item.vendor || "SS"}</td>
                            <td style={{ padding: "10px 8px" }}>{item.sku || "MWD" + item.id.slice(-4)}</td>
                            <td style={{ padding: "10px 8px" }}>{selectedOrder.displayFulfillmentStatus || "Delivered"}</td>
                            <td style={{ padding: "10px 8px", textAlign: "center", fontWeight: 600 }}>{item.quantity}</td>
                            <td style={{ padding: "10px 8px", textAlign: "right" }}>${unitPrice}</td>
                            <td style={{ padding: "10px 8px", textAlign: "right", fontWeight: 700 }}>${totalPrice}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                <div style={{ marginTop: "24px", display: "flex", justifyContent: "flex-end", gap: "12px" }}>
                  <button
                    type="button"
                    onClick={() => setPreviewModalOpen(true)}
                    style={{ padding: "10px 20px", borderRadius: "6px", border: "1px solid #cbd5e1", backgroundColor: "#ffffff", fontWeight: 600, fontSize: "14px", cursor: "pointer" }}
                  >
                    👁️ Preview HTML Email
                  </button>
                  <button
                    type="button"
                    onClick={handleSendOrderEmail}
                    disabled={isSubmitting}
                    style={{ padding: "10px 28px", borderRadius: "6px", border: "none", backgroundColor: "#2563eb", color: "#ffffff", fontWeight: 600, fontSize: "14px", cursor: isSubmitting ? "not-allowed" : "pointer" }}
                  >
                    {isSubmitting ? "Dispatching..." : "🚀 Send Email to Manufacturer"}
                  </button>
                </div>
              </div>
            ) : null}

          </div>
        )}

        {/* ----------------- TAB: SMTP SETTINGS ----------------- */}
        {activeTab === "smtp" && (
          <div style={{ backgroundColor: "#ffffff", borderRadius: "10px", border: "1px solid #e2e8f0", padding: "24px", maxWidth: "800px", margin: "0 auto", boxShadow: "0 1px 3px rgba(0,0,0,0.05)" }}>
            <h2 style={{ fontSize: "18px", fontWeight: 700, margin: "0 0 16px 0", color: "#0f172a" }}>
              SMTP Server Settings ({currentShop})
            </h2>

            <form onSubmit={handleSaveSmtp}>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "16px" }}>
                <div>
                  <label style={{ fontSize: "13px", fontWeight: 600, display: "block", marginBottom: "4px" }}>Host Server *</label>
                  <input type="text" required value={smtpHost} onChange={(e) => setSmtpHost(e.target.value)} style={{ width: "100%", padding: "8px 12px", borderRadius: "6px", border: "1px solid #cbd5e1", boxSizing: "border-box" }} />
                </div>
                <div style={{ display: "flex", gap: "10px" }}>
                  <div style={{ flex: 1 }}>
                    <label style={{ fontSize: "13px", fontWeight: 600, display: "block", marginBottom: "4px" }}>Port *</label>
                    <input type="number" required value={smtpPort} onChange={(e) => setSmtpPort(e.target.value)} style={{ width: "100%", padding: "8px 12px", borderRadius: "6px", border: "1px solid #cbd5e1", boxSizing: "border-box" }} />
                  </div>
                  <div style={{ display: "flex", alignItems: "flex-end", paddingBottom: "8px" }}>
                    <label style={{ fontSize: "13px", fontWeight: 600, display: "flex", alignItems: "center", gap: "6px", cursor: "pointer" }}>
                      <input type="checkbox" checked={smtpSecure} onChange={(e) => setSmtpSecure(e.target.checked)} /> SSL
                    </label>
                  </div>
                </div>

                <div>
                  <label style={{ fontSize: "13px", fontWeight: 600, display: "block", marginBottom: "4px" }}>SMTP User / Email *</label>
                  <input type="text" required value={smtpUser} onChange={(e) => setSmtpUser(e.target.value)} style={{ width: "100%", padding: "8px 12px", borderRadius: "6px", border: "1px solid #cbd5e1", boxSizing: "border-box" }} />
                </div>
                <div>
                  <label style={{ fontSize: "13px", fontWeight: 600, display: "block", marginBottom: "4px" }}>SMTP Password / App Password *</label>
                  <input type="password" value={smtpPassword} onChange={(e) => setSmtpPassword(e.target.value)} placeholder="••••••••" style={{ width: "100%", padding: "8px 12px", borderRadius: "6px", border: "1px solid #cbd5e1", boxSizing: "border-box" }} />
                </div>

                <div>
                  <label style={{ fontSize: "13px", fontWeight: 600, display: "block", marginBottom: "4px" }}>Sender Name</label>
                  <input type="text" value={smtpFromName} onChange={(e) => setSmtpFromName(e.target.value)} style={{ width: "100%", padding: "8px 12px", borderRadius: "6px", border: "1px solid #cbd5e1", boxSizing: "border-box" }} />
                </div>
                <div>
                  <label style={{ fontSize: "13px", fontWeight: 600, display: "block", marginBottom: "4px" }}>Sender From Email *</label>
                  <input type="email" required value={smtpFromEmail} onChange={(e) => setSmtpFromEmail(e.target.value)} style={{ width: "100%", padding: "8px 12px", borderRadius: "6px", border: "1px solid #cbd5e1", boxSizing: "border-box" }} />
                </div>

                <div>
                  <label style={{ fontSize: "13px", fontWeight: 600, display: "block", marginBottom: "4px" }}>Default CC</label>
                  <input type="text" value={smtpDefaultCc} onChange={(e) => setSmtpDefaultCc(e.target.value)} placeholder="trupti@anbazaar.com" style={{ width: "100%", padding: "8px 12px", borderRadius: "6px", border: "1px solid #cbd5e1", boxSizing: "border-box" }} />
                </div>
                <div>
                  <label style={{ fontSize: "13px", fontWeight: 600, display: "block", marginBottom: "4px" }}>Default BCC</label>
                  <input type="text" value={smtpDefaultBcc} onChange={(e) => setSmtpDefaultBcc(e.target.value)} style={{ width: "100%", padding: "8px 12px", borderRadius: "6px", border: "1px solid #cbd5e1", boxSizing: "border-box" }} />
                </div>

                <div style={{ gridColumn: "1 / -1" }}>
                  <label style={{ fontSize: "13px", fontWeight: 600, display: "block", marginBottom: "4px" }}>Subject Template</label>
                  <input type="text" value={smtpDefaultSubject} onChange={(e) => setSmtpDefaultSubject(e.target.value)} style={{ width: "100%", padding: "8px 12px", borderRadius: "6px", border: "1px solid #cbd5e1", boxSizing: "border-box" }} />
                </div>

                <div style={{ gridColumn: "1 / -1" }}>
                  <label style={{ fontSize: "13px", fontWeight: 600, display: "block", marginBottom: "4px" }}>Default Comments</label>
                  <textarea rows={3} value={smtpDefaultComments} onChange={(e) => setSmtpDefaultComments(e.target.value)} style={{ width: "100%", padding: "8px 12px", borderRadius: "6px", border: "1px solid #cbd5e1", fontFamily: "inherit", boxSizing: "border-box" }} />
                </div>
              </div>

              <div style={{ marginTop: "20px", display: "flex", justifyContent: "flex-end" }}>
                <button
                  type="submit"
                  disabled={isSubmitting}
                  style={{ padding: "10px 24px", borderRadius: "6px", border: "none", backgroundColor: "#2563eb", color: "#ffffff", fontWeight: 600, cursor: "pointer" }}
                >
                  {isSubmitting ? "Saving..." : "Save SMTP Configuration"}
                </button>
              </div>
            </form>

            <hr style={{ margin: "24px 0", borderColor: "#e2e8f0" }} />

            <h3 style={{ fontSize: "15px", fontWeight: 700, margin: "0 0 10px 0" }}>Test SMTP Handshake</h3>
            <div style={{ display: "flex", gap: "10px" }}>
              <input
                type="email"
                value={testRecipient}
                onChange={(e) => setTestRecipient(e.target.value)}
                placeholder="test-recipient@example.com"
                style={{ flex: 1, padding: "8px 12px", borderRadius: "6px", border: "1px solid #cbd5e1" }}
              />
              <button
                type="button"
                onClick={handleTestSmtp}
                disabled={isSubmitting}
                style={{ padding: "8px 16px", borderRadius: "6px", border: "1px solid #cbd5e1", backgroundColor: "#ffffff", fontWeight: 600, cursor: "pointer" }}
              >
                Send Test Email
              </button>
            </div>
          </div>
        )}

        {/* ----------------- TAB: PRODUCTS ----------------- */}
        {activeTab === "products" && (
          <div style={{ display: "grid", gridTemplateColumns: "1.5fr 1fr", gap: "24px" }}>
            <div style={{ backgroundColor: "#ffffff", borderRadius: "12px", border: "1px solid #e2e8f0", padding: "20px" }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "16px" }}>
                <h2 style={{ fontSize: "16px", fontWeight: 700, margin: 0 }}>Live Products ({products.length})</h2>
                <button type="button" onClick={openCreateModal} style={{ padding: "6px 14px", backgroundColor: "#2563eb", color: "#fff", border: "none", borderRadius: "6px", fontWeight: 600, cursor: "pointer" }}>
                  + Create Product
                </button>
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
                {products.map((p) => {
                  const isSel = p.id === selectedProductId;
                  const firstVar = p.variants?.edges[0]?.node;
                  return (
                    <div key={p.id} style={{ padding: "14px", borderRadius: "8px", border: isSel ? "2px solid #2563eb" : "1px solid #e2e8f0", backgroundColor: isSel ? "#eff6ff" : "#ffffff" }}>
                      <div style={{ display: "flex", justifyContent: "space-between" }}>
                        <button type="button" onClick={() => setSelectedProductId(p.id)} style={{ background: "none", border: "none", fontWeight: 700, fontSize: "14px", cursor: "pointer", color: "#0f172a", textAlign: "left" }}>
                          {p.title}
                        </button>
                        <span style={{ fontSize: "11px", fontWeight: 700, padding: "2px 8px", borderRadius: "10px", backgroundColor: "#dcfce7", color: "#15803d" }}>{p.status}</span>
                      </div>
                      <div style={{ display: "flex", justifyContent: "space-between", marginTop: "8px", fontSize: "12px", color: "#64748b" }}>
                        <span>Price: <strong>${firstVar?.price || "0.00"}</strong></span>
                        <div style={{ display: "flex", gap: "6px" }}>
                          <button type="button" onClick={() => openEditModal(p)} style={{ padding: "2px 8px", fontSize: "11px", borderRadius: "4px", border: "1px solid #cbd5e1", backgroundColor: "#fff", cursor: "pointer" }}>Edit</button>
                          <button type="button" onClick={() => handleArchive(p.id)} style={{ padding: "2px 8px", fontSize: "11px", borderRadius: "4px", border: "1px solid #fecaca", backgroundColor: "#fef2f2", color: "#b91c1c", cursor: "pointer" }}>Archive</button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Product Details Inspector */}
            <div>
              {selectedProduct ? (
                <div style={{ backgroundColor: "#ffffff", borderRadius: "12px", border: "1px solid #e2e8f0", padding: "20px" }}>
                  <h3 style={{ fontSize: "16px", fontWeight: 700, margin: "0 0 12px 0" }}>{selectedProduct.title}</h3>
                  <p style={{ fontSize: "13px", color: "#64748b" }}>{selectedProduct.description || "No description."}</p>
                  <pre style={{ fontSize: "11px", backgroundColor: "#0f172a", color: "#f8fafc", padding: "12px", borderRadius: "6px", maxHeight: "250px", overflowY: "auto" }}>
                    <code>{JSON.stringify(selectedProduct, null, 2)}</code>
                  </pre>
                </div>
              ) : null}
            </div>
          </div>
        )}

      </main>

      {/* HTML EMAIL PREVIEW MODAL */}
      {previewModalOpen && (
        <div style={{ position: "fixed", inset: 0, backgroundColor: "rgba(0,0,0,0.6)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 9999, padding: "20px" }}>
          <div style={{ backgroundColor: "#ffffff", borderRadius: "10px", maxWidth: "800px", width: "100%", maxHeight: "90vh", display: "flex", flexDirection: "column", overflow: "hidden" }}>
            <div style={{ padding: "16px 20px", borderBottom: "1px solid #e2e8f0", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <strong style={{ fontSize: "16px" }}>📧 HTML Email Live Preview</strong>
              <button type="button" onClick={() => setPreviewModalOpen(false)} style={{ background: "none", border: "none", fontSize: "20px", cursor: "pointer" }}>&times;</button>
            </div>
            <div style={{ padding: "16px", overflowY: "auto", flex: 1, backgroundColor: "#f1f5f9" }}>
              <iframe title="Preview" srcDoc={previewHtml} style={{ width: "100%", minHeight: "450px", border: "none", borderRadius: "6px", backgroundColor: "#fff" }} />
            </div>
            <div style={{ padding: "12px 20px", borderTop: "1px solid #e2e8f0", display: "flex", justifyContent: "flex-end", gap: "10px" }}>
              <button type="button" onClick={() => setPreviewModalOpen(false)} style={{ padding: "8px 16px", borderRadius: "6px", border: "1px solid #cbd5e1", backgroundColor: "#fff", cursor: "pointer" }}>Close</button>
              <button
                type="button"
                onClick={(e) => {
                  setPreviewModalOpen(false);
                  handleSendOrderEmail(e);
                }}
                disabled={isSubmitting}
                style={{ padding: "8px 20px", borderRadius: "6px", border: "none", backgroundColor: "#2563eb", color: "#fff", fontWeight: 600, cursor: "pointer" }}
              >
                Send Email Now
              </button>
            </div>
          </div>
        </div>
      )}

      {/* CREATE MODAL */}
      {modalMode === "create" && (
        <div style={{ position: "fixed", inset: 0, backgroundColor: "rgba(0,0,0,0.5)", display: "flex", alignItems: "center", justifyContent: "center", padding: "20px", zIndex: 50 }}>
          <div style={{ backgroundColor: "#ffffff", borderRadius: "12px", maxWidth: "500px", width: "100%", padding: "24px" }}>
            <h2 style={{ fontSize: "18px", fontWeight: 700, margin: "0 0 16px 0" }}>Create Product</h2>
            <form onSubmit={handleCreateSubmit}>
              <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
                <div>
                  <label style={{ fontSize: "13px", fontWeight: 600, display: "block", marginBottom: "4px" }}>Title *</label>
                  <input type="text" required value={title} onChange={(e) => setTitle(e.target.value)} style={{ width: "100%", padding: "8px 12px", borderRadius: "6px", border: "1px solid #cbd5e1", boxSizing: "border-box" }} />
                </div>
                <div>
                  <label style={{ fontSize: "13px", fontWeight: 600, display: "block", marginBottom: "4px" }}>Description</label>
                  <textarea rows={3} value={description} onChange={(e) => setDescription(e.target.value)} style={{ width: "100%", padding: "8px 12px", borderRadius: "6px", border: "1px solid #cbd5e1", boxSizing: "border-box" }} />
                </div>
                <div>
                  <label style={{ fontSize: "13px", fontWeight: 600, display: "block", marginBottom: "4px" }}>Price ($)</label>
                  <input type="number" step="0.01" value={price} onChange={(e) => setPrice(e.target.value)} style={{ width: "100%", padding: "8px 12px", borderRadius: "6px", border: "1px solid #cbd5e1", boxSizing: "border-box" }} />
                </div>
                <div style={{ display: "flex", justifyContent: "flex-end", gap: "10px", marginTop: "10px" }}>
                  <button type="button" onClick={() => setModalMode(null)} style={{ padding: "8px 16px", borderRadius: "6px", border: "1px solid #cbd5e1", backgroundColor: "#fff", cursor: "pointer" }}>Cancel</button>
                  <button type="submit" style={{ padding: "8px 16px", borderRadius: "6px", border: "none", backgroundColor: "#2563eb", color: "#fff", fontWeight: 600, cursor: "pointer" }}>Push to Shopify</button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* EDIT MODAL */}
      {modalMode === "edit" && selectedProduct && (
        <div style={{ position: "fixed", inset: 0, backgroundColor: "rgba(0,0,0,0.5)", display: "flex", alignItems: "center", justifyContent: "center", padding: "20px", zIndex: 50 }}>
          <div style={{ backgroundColor: "#ffffff", borderRadius: "12px", maxWidth: "500px", width: "100%", padding: "24px" }}>
            <h2 style={{ fontSize: "18px", fontWeight: 700, margin: "0 0 16px 0" }}>Edit Product</h2>
            <form onSubmit={handleEditSubmit}>
              <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
                <div>
                  <label style={{ fontSize: "13px", fontWeight: 600, display: "block", marginBottom: "4px" }}>Title *</label>
                  <input type="text" required value={title} onChange={(e) => setTitle(e.target.value)} style={{ width: "100%", padding: "8px 12px", borderRadius: "6px", border: "1px solid #cbd5e1", boxSizing: "border-box" }} />
                </div>
                <div>
                  <label style={{ fontSize: "13px", fontWeight: 600, display: "block", marginBottom: "4px" }}>Price ($)</label>
                  <input type="number" step="0.01" value={price} onChange={(e) => setPrice(e.target.value)} style={{ width: "100%", padding: "8px 12px", borderRadius: "6px", border: "1px solid #cbd5e1", boxSizing: "border-box" }} />
                </div>
                <div style={{ display: "flex", justifyContent: "flex-end", gap: "10px", marginTop: "10px" }}>
                  <button type="button" onClick={() => setModalMode(null)} style={{ padding: "8px 16px", borderRadius: "6px", border: "1px solid #cbd5e1", backgroundColor: "#fff", cursor: "pointer" }}>Cancel</button>
                  <button type="submit" style={{ padding: "8px 16px", borderRadius: "6px", border: "none", backgroundColor: "#2563eb", color: "#fff", fontWeight: 600, cursor: "pointer" }}>Save</button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}

    </div>
  );
}
