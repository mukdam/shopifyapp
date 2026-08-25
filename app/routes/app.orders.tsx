import { useState, useMemo } from "react";
import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useLoaderData, useFetcher, useRouteError } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate } from "../shopify.server";
import {
  getSmtpSetting,
  sendOrderEmail,
  getEmailLogsForOrder,
} from "../services/email.server";
import {
  generateOrderEmailHtml,
  type SelectedOptionItem,
  type OrderEmailPayload,
} from "../utils/emailTemplate";

export interface CustomAttribute {
  key: string;
  value: string;
}

export interface LineItemNode {
  id: string;
  title: string;
  quantity: number;
  sku: string | null;
  vendor: string | null;
  image: {
    url: string;
    altText: string | null;
  } | null;
  variant: {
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
  discountedTotalSet?: {
    shopMoney: {
      amount: string;
      currencyCode: string;
    };
  } | null;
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

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const url = new URL(request.url);
  const selectedIdParam = url.searchParams.get("orderId");

  let orders: OrderNode[] = [];
  let needsCustomerScope = false;

  try {
    // Query live Orders with Customer details
    const response = await admin.graphql(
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
                lineItems(first: 50) {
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
                      discountedTotalSet {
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

    const responseJson = (await response.json()) as {
      errors?: Array<{ message: string }>;
      data?: { orders?: { edges?: Array<{ node: OrderNode }> } };
    };
    if (responseJson.errors && responseJson.errors.length > 0) {
      throw new Error(responseJson.errors[0]?.message || "GraphQL error");
    }

    orders =
      responseJson.data?.orders?.edges?.map(
        (edge: { node: OrderNode }) => edge.node,
      ) ?? [];
  } catch {
    needsCustomerScope = true;

    // Fallback: Query orders without restricted customer fields
    const fallbackResponse = await admin.graphql(
      `#graphql
        query getOrdersFallback {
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
                lineItems(first: 50) {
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
                      discountedTotalSet {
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
    const fallbackJson = await fallbackResponse.json();
    orders =
      fallbackJson.data?.orders?.edges?.map(
        (edge: { node: OrderNode }) => ({ ...edge.node, customer: null }),
      ) ?? [];
  }

  const activeOrderId = selectedIdParam || (orders.length > 0 ? orders[0].id : "");
  const [smtpConfig, emailLogs] = await Promise.all([
    getSmtpSetting(session.shop),
    activeOrderId ? getEmailLogsForOrder(session.shop, activeOrderId) : [],
  ]);

  return {
    shop: session.shop,
    orders,
    smtpConfig,
    emailLogs,
    selectedIdParam: activeOrderId,
    needsCustomerScope,
  };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const formData = await request.formData();
  const intent = formData.get("intent") as string;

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

    if (!recipientEmail) {
      return {
        success: false,
        intent: "send_order_email",
        error: "Recipient email address is required.",
      };
    }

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

    try {
      const result = await sendOrderEmail(session.shop, payload);
      return {
        success: true,
        intent: "send_order_email",
        message: result.message,
      };
    } catch (err: unknown) {
      const error = err as Error;
      return {
        success: false,
        intent: "send_order_email",
        error: error.message || "Failed to send order email.",
      };
    }
  }

  return { success: false, intent: "unknown", error: "Invalid intent" };
};

export default function OrdersPage() {
  const { shop, orders, smtpConfig, emailLogs, selectedIdParam, needsCustomerScope } = useLoaderData<typeof loader>();
  const fetcher = useFetcher<typeof action>();

  const [selectedOrderId, setSelectedOrderId] = useState<string | null>(
    selectedIdParam || (orders.length > 0 ? orders[0].id : null),
  );
  const [activeView, setActiveView] = useState<"details" | "send_manufacturer">("send_manufacturer");

  // Selected Order
  const selectedOrder = orders.find((o) => o.id === selectedOrderId) || orders[0];

  // Send to Manufacturer Form States
  const [comments, setComments] = useState<string>(smtpConfig?.defaultComments || "");
  const [recipientEmail, setRecipientEmail] = useState<string>(
    selectedOrder?.customer?.email || smtpConfig?.user || "",
  );
  const [recipientType, setRecipientType] = useState<"customer" | "manufacturer" | "custom">("manufacturer");
  const [ccOption, setCcOption] = useState<string>(smtpConfig?.defaultCc || "NF : trupti@anbazaar.com");
  const [bccEmail, setBccEmail] = useState<string>(smtpConfig?.defaultBcc || "");
  const [sendProductDetails, setSendProductDetails] = useState<boolean>(true);
  const [sendWithImages, setSendWithImages] = useState<boolean>(true);
  const [sendWithSelectedOptions, setSendWithSelectedOptions] = useState<boolean>(true);
  const [previewModalOpen, setPreviewModalOpen] = useState<boolean>(false);

  // Line Item & Sub-property Selection State
  // { [lineItemId]: boolean }
  const [selectedItemIds, setSelectedItemIds] = useState<Record<string, boolean>>({});
  // { [lineItemId]: { [attrIndex]: boolean } }
  const [selectedAttributesMap, setSelectedAttributesMap] = useState<Record<string, Record<number, boolean>>>({});

  // Initialize selections when selected order changes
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

    // Update recipient based on selected order
    if (recipientType === "customer" && selectedOrder.customer?.email) {
      setRecipientEmail(selectedOrder.customer.email);
    }
  }, [selectedOrder, recipientType]);

  // Compute email subject
  const computedSubject = useMemo(() => {
    const template = smtpConfig?.defaultSubject || "Order Specification - {order_name}";
    return template.replace("{order_name}", selectedOrder ? selectedOrder.name : "");
  }, [smtpConfig, selectedOrder]);

  // Prepare array of selected items with checked options for preview and submission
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

  // Generate preview HTML string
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
      shop,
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
    shop,
  ]);

  const toggleLineItem = (itemId: string) => {
    setSelectedItemIds((prev) => ({
      ...prev,
      [itemId]: !prev[itemId],
    }));
  };

  const toggleAttribute = (itemId: string, attrIdx: number) => {
    setSelectedAttributesMap((prev) => {
      const currentItemMap = prev[itemId] || {};
      const currentVal = currentItemMap[attrIdx] !== false;
      return {
        ...prev,
        [itemId]: {
          ...currentItemMap,
          [attrIdx]: !currentVal,
        },
      };
    });
  };

  const handleSendEmail = (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedOrder) return;
    if (!recipientEmail) {
      alert("Please specify a recipient email address.");
      return;
    }

    fetcher.submit(
      {
        intent: "send_order_email",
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

  const isSubmitting = fetcher.state !== "idle";

  return (
    <s-page heading="Orders & Manufacturer Dispatch">
      {/* Top action / navigation bar */}
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "16px" }}>
        <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
          <button
            type="button"
            onClick={() => setActiveView(activeView === "send_manufacturer" ? "details" : "send_manufacturer")}
            style={{
              padding: "6px 14px",
              borderRadius: "6px",
              border: "1px solid #cbd5e1",
              backgroundColor: "#ffffff",
              fontWeight: 600,
              fontSize: "13px",
              cursor: "pointer",
              display: "flex",
              alignItems: "center",
              gap: "6px",
            }}
          >
            {activeView === "send_manufacturer" ? "📋 View Standard Order Details" : "✉️ Send to Manufacturer / Client"}
          </button>
        </div>

        {!smtpConfig?.host && (
          <div style={{ backgroundColor: "#fef3c7", border: "1px solid #fde68a", color: "#b45309", padding: "6px 12px", borderRadius: "6px", fontSize: "12px", display: "flex", alignItems: "center", gap: "6px" }}>
            <span>⚠️</span>
            <span>
              SMTP not configured. <a href="/app/smtp" style={{ color: "#b45309", fontWeight: 700, textDecoration: "underline" }}>Configure SMTP Server</a> to send live emails.
            </span>
          </div>
        )}
      </div>

      {needsCustomerScope && (
        <div style={{ padding: "12px 16px", borderRadius: "8px", backgroundColor: "#eff6ff", border: "1px solid #bfdbfe", color: "#1e40af", fontSize: "13px", marginBottom: "16px", display: "flex", alignItems: "center", gap: "8px" }}>
          <span>ℹ️</span>
          <div>
            <strong>Permission Update:</strong> <code>read_customers</code> scope has been configured in your app. When you restart <code>npm run dev</code> or re-open the app in Shopify Admin, approve the updated permissions to load customer names & emails automatically.
          </div>
        </div>
      )}

      {/* Status Banners */}
      {fetcher.data?.error && (
        <div style={{ padding: "12px 16px", borderRadius: "8px", backgroundColor: "#fef2f2", border: "1px solid #fecaca", color: "#b91c1c", fontSize: "14px", marginBottom: "16px", display: "flex", alignItems: "center", gap: "8px" }}>
          <span>⚠️</span>
          <div><strong>Error:</strong> {fetcher.data.error}</div>
        </div>
      )}

      {fetcher.data?.message && (
        <div style={{ padding: "12px 16px", borderRadius: "8px", backgroundColor: "#f0fdf4", border: "1px solid #bbf7d0", color: "#15803d", fontSize: "14px", marginBottom: "16px", display: "flex", alignItems: "center", gap: "8px" }}>
          <span>✓</span>
          <div><strong>Sent:</strong> {fetcher.data.message}</div>
        </div>
      )}

      {/* Main Split Layout: Orders List on Left (Compact), Active Order Workspace on Right */}
      <div style={{ display: "grid", gridTemplateColumns: "320px 1fr", gap: "20px", alignItems: "start" }}>
        
        {/* Left Column: Order Selector Sidebar */}
        <div style={{ backgroundColor: "#ffffff", borderRadius: "8px", border: "1px solid #e2e8f0", padding: "12px", boxShadow: "0 1px 3px rgba(0,0,0,0.05)" }}>
          <div style={{ fontSize: "13px", fontWeight: 700, color: "#475569", marginBottom: "10px", textTransform: "uppercase", letterSpacing: "0.5px" }}>
            Orders ({orders.length})
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: "8px", maxHeight: "80vh", overflowY: "auto" }}>
            {orders.map((order) => {
              const isSelected = order.id === selectedOrderId;
              const hasCustom = order.lineItems.edges.some(
                (item) => item.node.customAttributes && item.node.customAttributes.length > 0,
              );

              return (
                <button
                  type="button"
                  key={order.id}
                  onClick={() => setSelectedOrderId(order.id)}
                  style={{
                    display: "block",
                    width: "100%",
                    textAlign: "left",
                    padding: "10px 12px",
                    borderRadius: "6px",
                    border: isSelected ? "2px solid #008060" : "1px solid #e2e8f0",
                    backgroundColor: isSelected ? "#f6fdf9" : "#ffffff",
                    cursor: "pointer",
                    transition: "all 0.15s ease",
                    fontFamily: "inherit",
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <strong style={{ fontSize: "14px", color: "#0f172a" }}>{order.name}</strong>
                    {hasCustom && (
                      <span style={{ fontSize: "10px", fontWeight: 700, padding: "1px 5px", borderRadius: "3px", backgroundColor: "#eff6ff", color: "#2563eb", border: "1px solid #bfdbfe" }}>
                        📐 Custom
                      </span>
                    )}
                  </div>
                  <div style={{ fontSize: "12px", color: "#64748b", marginTop: "4px" }}>
                    {order.customer?.displayName || "Guest"}
                  </div>
                  <div style={{ display: "flex", justifyContent: "space-between", marginTop: "4px", fontSize: "11px", color: "#94a3b8" }}>
                    <span>{new Date(order.createdAt).toLocaleDateString()}</span>
                    <strong style={{ color: "#0f172a" }}>
                      ${order.totalPriceSet.shopMoney.amount}
                    </strong>
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Right Column: Order Panel Workspace */}
        {selectedOrder ? (
          <div style={{ display: "flex", flexDirection: "column", gap: "20px" }}>
            
            {/* Top Order Reference Bar matching the screenshot: #021839 */}
            <div style={{ backgroundColor: "#ffffff", padding: "14px 20px", borderRadius: "8px", border: "1px solid #e2e8f0", display: "flex", justifyContent: "space-between", alignItems: "center", boxShadow: "0 1px 2px rgba(0,0,0,0.05)" }}>
              <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
                <h2 style={{ fontSize: "22px", fontWeight: 700, margin: 0, color: "#0f172a" }}>
                  {selectedOrder.name}
                </h2>
                <span style={{ fontSize: "12px", padding: "2px 8px", borderRadius: "12px", backgroundColor: selectedOrder.displayFinancialStatus === "PAID" ? "#dcfce7" : "#fef3c7", color: selectedOrder.displayFinancialStatus === "PAID" ? "#15803d" : "#b45309", fontWeight: 600 }}>
                  {selectedOrder.displayFinancialStatus || "PAID"}
                </span>
                <span style={{ fontSize: "12px", padding: "2px 8px", borderRadius: "12px", backgroundColor: selectedOrder.displayFulfillmentStatus === "FULFILLED" ? "#dcfce7" : "#f1f5f9", color: selectedOrder.displayFulfillmentStatus === "FULFILLED" ? "#15803d" : "#475569", fontWeight: 600 }}>
                  {selectedOrder.displayFulfillmentStatus || "UNFULFILLED"}
                </span>
              </div>

              <div style={{ display: "flex", gap: "10px", alignItems: "center" }}>
                <button
                  type="button"
                  onClick={() => setPreviewModalOpen(true)}
                  style={{
                    backgroundColor: "#ffffff",
                    color: "#334155",
                    padding: "8px 16px",
                    borderRadius: "6px",
                    border: "1px solid #cbd5e1",
                    fontWeight: 600,
                    fontSize: "13px",
                    cursor: "pointer",
                  }}
                >
                  👁️ Preview Email
                </button>
                <button
                  type="button"
                  onClick={handleSendEmail}
                  disabled={isSubmitting}
                  style={{
                    backgroundColor: "#008060",
                    color: "#ffffff",
                    padding: "8px 20px",
                    borderRadius: "6px",
                    border: "none",
                    fontWeight: 600,
                    fontSize: "13px",
                    cursor: isSubmitting ? "not-allowed" : "pointer",
                    display: "flex",
                    alignItems: "center",
                    gap: "6px",
                  }}
                >
                  {isSubmitting ? "Sending..." : "✉️ Send to Manufacturer / Client"}
                </button>
              </div>
            </div>

            {activeView === "send_manufacturer" ? (
              /* =========================================================================
                 SEND TO MANUFACTURER / CLIENT WORKSPACE (MATCHING SCREENSHOT)
              ========================================================================== */
              <div style={{ backgroundColor: "#ffffff", borderRadius: "8px", border: "1px solid #e2e8f0", padding: "24px", boxShadow: "0 1px 3px rgba(0,0,0,0.05)" }}>
                
                <h3 style={{ fontSize: "17px", fontWeight: 700, margin: "0 0 16px 0", color: "#0f172a", borderBottom: "1px solid #e2e8f0", paddingBottom: "10px" }}>
                  Send to Manufacturer
                </h3>

                {/* Recipient & CC / BCC Config */}
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "16px", marginBottom: "16px" }}>
                  
                  {/* Recipient / Send To */}
                  <div>
                    <label style={{ fontSize: "13px", fontWeight: 600, color: "#334155", display: "block", marginBottom: "6px" }}>
                      Send To (Recipient):
                    </label>
                    <div style={{ display: "flex", gap: "8px", marginBottom: "6px" }}>
                      <select
                        value={recipientType}
                        onChange={(e) => {
                          const type = e.target.value as "customer" | "manufacturer" | "custom";
                          setRecipientType(type);
                          if (type === "customer" && selectedOrder.customer?.email) {
                            setRecipientEmail(selectedOrder.customer.email);
                          } else if (type === "manufacturer") {
                            setRecipientEmail(smtpConfig?.user || "mfg@factory.com");
                          }
                        }}
                        style={{ padding: "8px", borderRadius: "6px", border: "1px solid #cbd5e1", fontSize: "13px" }}
                      >
                        <option value="manufacturer">Manufacturer / Vendor</option>
                        <option value="customer">Client / Customer</option>
                        <option value="custom">Custom Recipient</option>
                      </select>
                      <input
                        type="email"
                        required
                        value={recipientEmail}
                        onChange={(e) => setRecipientEmail(e.target.value)}
                        placeholder="recipient@example.com"
                        style={{ flex: 1, padding: "8px 12px", borderRadius: "6px", border: "1px solid #cbd5e1", fontSize: "13px" }}
                      />
                    </div>
                  </div>

                  {/* CC to & BCC to */}
                  <div style={{ display: "flex", gap: "12px" }}>
                    <div style={{ flex: 1 }}>
                      <label style={{ fontSize: "13px", fontWeight: 600, color: "#334155", display: "block", marginBottom: "6px" }}>
                        CC to:
                      </label>
                      <input
                        type="text"
                        value={ccOption}
                        onChange={(e) => setCcOption(e.target.value)}
                        placeholder="NF : trupti@anbazaar.com"
                        style={{ width: "100%", padding: "8px 12px", borderRadius: "6px", border: "1px solid #cbd5e1", fontSize: "13px", boxSizing: "border-box" }}
                      />
                    </div>
                    <div style={{ flex: 1 }}>
                      <label style={{ fontSize: "13px", fontWeight: 600, color: "#334155", display: "block", marginBottom: "6px" }}>
                        BCC to:
                      </label>
                      <input
                        type="text"
                        value={bccEmail}
                        onChange={(e) => setBccEmail(e.target.value)}
                        placeholder="archive@store.com"
                        style={{ width: "100%", padding: "8px 12px", borderRadius: "6px", border: "1px solid #cbd5e1", fontSize: "13px", boxSizing: "border-box" }}
                      />
                    </div>
                  </div>

                </div>

                {/* Comments Textarea */}
                <div style={{ marginBottom: "20px" }}>
                  <label style={{ fontSize: "13px", fontWeight: 600, color: "#334155", display: "block", marginBottom: "6px" }}>
                    Comments:
                  </label>
                  <textarea
                    rows={4}
                    value={comments}
                    onChange={(e) => setComments(e.target.value)}
                    placeholder="Enter manufacturing notes, urgent delivery instructions, or stitching reminders..."
                    style={{
                      width: "100%",
                      padding: "10px 12px",
                      borderRadius: "6px",
                      border: "1px solid #cbd5e1",
                      fontSize: "13px",
                      fontFamily: "inherit",
                      boxSizing: "border-box",
                    }}
                  />
                </div>

                {/* Radio Options matching screenshot */}
                <div style={{ display: "flex", flexDirection: "column", gap: "8px", marginBottom: "24px", fontSize: "13px", color: "#334155" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: "20px" }}>
                    <span style={{ width: "300px", fontWeight: 500 }}>Send Product Details:</span>
                    <label style={{ display: "flex", alignItems: "center", gap: "4px", cursor: "pointer" }}>
                      <input
                        type="radio"
                        name="sendProductDetails"
                        checked={sendProductDetails}
                        onChange={() => setSendProductDetails(true)}
                      />
                      Yes
                    </label>
                    <label style={{ display: "flex", alignItems: "center", gap: "4px", cursor: "pointer" }}>
                      <input
                        type="radio"
                        name="sendProductDetails"
                        checked={!sendProductDetails}
                        onChange={() => setSendProductDetails(false)}
                      />
                      No
                    </label>
                  </div>

                  <div style={{ display: "flex", alignItems: "center", gap: "20px" }}>
                    <span style={{ width: "300px", fontWeight: 500 }}>Send Products Details with Images:</span>
                    <label style={{ display: "flex", alignItems: "center", gap: "4px", cursor: "pointer" }}>
                      <input
                        type="radio"
                        name="sendWithImages"
                        checked={sendWithImages}
                        onChange={() => setSendWithImages(true)}
                      />
                      Yes
                    </label>
                    <label style={{ display: "flex", alignItems: "center", gap: "4px", cursor: "pointer" }}>
                      <input
                        type="radio"
                        name="sendWithImages"
                        checked={!sendWithImages}
                        onChange={() => setSendWithImages(false)}
                      />
                      No
                    </label>
                  </div>

                  <div style={{ display: "flex", alignItems: "center", gap: "20px" }}>
                    <span style={{ width: "300px", fontWeight: 500 }}>Send Product Details with Selected Options:</span>
                    <label style={{ display: "flex", alignItems: "center", gap: "4px", cursor: "pointer" }}>
                      <input
                        type="radio"
                        name="sendWithSelectedOptions"
                        checked={sendWithSelectedOptions}
                        onChange={() => setSendWithSelectedOptions(true)}
                      />
                      Yes
                    </label>
                    <label style={{ display: "flex", alignItems: "center", gap: "4px", cursor: "pointer" }}>
                      <input
                        type="radio"
                        name="sendWithSelectedOptions"
                        checked={!sendWithSelectedOptions}
                        onChange={() => setSendWithSelectedOptions(false)}
                      />
                      No
                    </label>
                  </div>
                </div>

                {/* Customer Notes */}
                <div style={{ marginBottom: "24px" }}>
                  <h4 style={{ fontSize: "14px", fontWeight: 700, margin: "0 0 8px 0", color: "#0f172a" }}>
                    Customer Notes:
                  </h4>
                  <div style={{ padding: "10px 14px", backgroundColor: "#f8fafc", borderRadius: "6px", border: "1px solid #e2e8f0", fontSize: "13px", color: selectedOrder.note ? "#0f172a" : "#94a3b8" }}>
                    {selectedOrder.note || "No customer notes recorded on this order."}
                  </div>
                </div>

                {/* Products & Custom Options Selection Table */}
                <div style={{ overflowX: "auto" }}>
                  <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "13px", textAlign: "left" }}>
                    <thead>
                      <tr style={{ borderBottom: "2px solid #cbd5e1", color: "#475569", fontSize: "12px", textTransform: "uppercase" }}>
                        <th style={{ padding: "10px 8px", width: "40%" }}>Product</th>
                        <th style={{ padding: "10px 8px" }}>Mfg Name</th>
                        <th style={{ padding: "10px 8px" }}>Mfg Code</th>
                        <th style={{ padding: "10px 8px" }}>Vendor Catalog Code</th>
                        <th style={{ padding: "10px 8px" }}>Int. Status</th>
                        <th style={{ padding: "10px 8px" }}>Model</th>
                        <th style={{ padding: "10px 8px", textAlign: "center" }}>Qty</th>
                        <th style={{ padding: "10px 8px", textAlign: "right" }}>Tax</th>
                        <th style={{ padding: "10px 8px", textAlign: "right" }}>Price</th>
                        <th style={{ padding: "10px 8px", textAlign: "right" }}>Total</th>
                      </tr>
                    </thead>
                    <tbody>
                      {lineItemsList.map((item) => {
                        const isChecked = selectedItemIds[item.id] !== false;
                        const itemAttrMap = selectedAttributesMap[item.id] || {};
                        const unitPrice = item.originalUnitPriceSet?.shopMoney?.amount || "0.00";
                        const totalPrice = (Number(unitPrice) * item.quantity).toFixed(2);
                        const mfgCode = item.sku || "MWD" + item.id.replace(/\D/g, "").slice(-4);
                        const model = item.variant?.title || item.sku || "STD-01";

                        return (
                          <tr key={item.id} style={{ borderBottom: "1px solid #e2e8f0", verticalAlign: "top" }}>
                            
                            {/* Product column with sub-checkboxes for each option */}
                            <td style={{ padding: "12px 8px" }}>
                              <div style={{ display: "flex", alignItems: "flex-start", gap: "8px" }}>
                                <input
                                  type="checkbox"
                                  checked={isChecked}
                                  onChange={() => toggleLineItem(item.id)}
                                  style={{ marginTop: "3px", width: "16px", height: "16px", cursor: "pointer" }}
                                />
                                <div>
                                  <div style={{ fontWeight: 600, color: "#0f172a" }}>
                                    {item.title}
                                  </div>

                                  {/* Custom Options with individual sub-checkboxes */}
                                  {item.customAttributes && item.customAttributes.length > 0 && (
                                    <div style={{ marginTop: "8px", display: "flex", flexDirection: "column", gap: "4px", paddingLeft: "4px" }}>
                                      {item.customAttributes.map((attr, idx) => {
                                        const isAttrChecked = itemAttrMap[idx] !== false;
                                        return (
                                          <label
                                            key={idx}
                                            style={{
                                              display: "flex",
                                              alignItems: "center",
                                              gap: "6px",
                                              fontSize: "12px",
                                              color: isAttrChecked ? "#1e293b" : "#94a3b8",
                                              cursor: "pointer",
                                            }}
                                          >
                                            <input
                                              type="checkbox"
                                              checked={isAttrChecked}
                                              disabled={!isChecked}
                                              onChange={() => toggleAttribute(item.id, idx)}
                                              style={{ width: "14px", height: "14px", cursor: isChecked ? "pointer" : "not-allowed" }}
                                            />
                                            <span>
                                              <strong>{attr.key}:</strong>{" "}
                                              {attr.value.startsWith("http") || attr.value.startsWith("data:") ? (
                                                <a href={attr.value} target="_blank" rel="noreferrer" style={{ color: "#2563eb" }}>
                                                  View Attached File ↗
                                                </a>
                                              ) : (
                                                attr.value
                                              )}
                                            </span>
                                          </label>
                                        );
                                      })}
                                    </div>
                                  )}
                                </div>
                              </div>
                            </td>

                            {/* Mfg Name */}
                            <td style={{ padding: "12px 8px", color: "#475569" }}>
                              {item.vendor || "SS"}
                            </td>

                            {/* Mfg Code */}
                            <td style={{ padding: "12px 8px", color: "#475569" }}>
                              {mfgCode}
                            </td>

                            {/* Vendor Catalog Code */}
                            <td style={{ padding: "12px 8px", color: "#475569" }}>
                              {item.variant?.barcode || "RT" + item.id.replace(/\D/g, "").slice(-4)}
                            </td>

                            {/* Int. Status */}
                            <td style={{ padding: "12px 8px" }}>
                              <span style={{ padding: "2px 6px", borderRadius: "4px", backgroundColor: "#f1f5f9", color: "#475569", fontSize: "11px", fontWeight: 600 }}>
                                {selectedOrder.displayFulfillmentStatus || "Delivered"}
                              </span>
                            </td>

                            {/* Model */}
                            <td style={{ padding: "12px 8px", color: "#475569" }}>
                              {model}
                            </td>

                            {/* Qty */}
                            <td style={{ padding: "12px 8px", textAlign: "center", fontWeight: 600 }}>
                              {item.quantity}
                            </td>

                            {/* Tax */}
                            <td style={{ padding: "12px 8px", textAlign: "right", color: "#64748b" }}>
                              {selectedOrder.totalTaxSet?.shopMoney?.amount ? `$${selectedOrder.totalTaxSet.shopMoney.amount}` : "$0.00"}
                            </td>

                            {/* Price */}
                            <td style={{ padding: "12px 8px", textAlign: "right", color: "#475569" }}>
                              ${unitPrice}
                            </td>

                            {/* Total */}
                            <td style={{ padding: "12px 8px", textAlign: "right", fontWeight: 700, color: "#0f172a" }}>
                              ${totalPrice}
                            </td>

                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {/* Bottom Send & Preview Actions */}
                <div style={{ marginTop: "24px", display: "flex", justifyContent: "flex-end", gap: "12px" }}>
                  <button
                    type="button"
                    onClick={() => setPreviewModalOpen(true)}
                    style={{
                      backgroundColor: "#ffffff",
                      color: "#334155",
                      padding: "10px 20px",
                      borderRadius: "6px",
                      border: "1px solid #cbd5e1",
                      fontWeight: 600,
                      fontSize: "14px",
                      cursor: "pointer",
                    }}
                  >
                    👁️ Preview HTML Email
                  </button>
                  <button
                    type="button"
                    onClick={handleSendEmail}
                    disabled={isSubmitting}
                    style={{
                      backgroundColor: "#008060",
                      color: "#ffffff",
                      padding: "10px 28px",
                      borderRadius: "6px",
                      border: "none",
                      fontWeight: 600,
                      fontSize: "14px",
                      cursor: isSubmitting ? "not-allowed" : "pointer",
                      display: "flex",
                      alignItems: "center",
                      gap: "8px",
                    }}
                  >
                    {isSubmitting ? "Dispatching Email..." : "🚀 Send Email to Manufacturer"}
                  </button>
                </div>

                {/* Dispatched Email History for this order */}
                {emailLogs.length > 0 && (
                  <div style={{ marginTop: "32px", borderTop: "1px solid #e2e8f0", paddingTop: "20px" }}>
                    <h4 style={{ fontSize: "14px", fontWeight: 700, color: "#0f172a", margin: "0 0 12px 0" }}>
                      Dispatched Email History ({emailLogs.length})
                    </h4>
                    <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
                      {emailLogs.map((log) => (
                        <div
                          key={log.id}
                          style={{
                            padding: "10px 14px",
                            backgroundColor: "#f8fafc",
                            borderRadius: "6px",
                            border: "1px solid #e2e8f0",
                            display: "flex",
                            justifyContent: "space-between",
                            alignItems: "center",
                            fontSize: "13px",
                          }}
                        >
                          <div>
                            <span style={{ fontWeight: 600, color: "#0f172a" }}>Sent to: {log.recipient}</span>
                            {log.cc && <span style={{ color: "#64748b", marginLeft: "8px", fontSize: "12px" }}>CC: {log.cc}</span>}
                            <div style={{ color: "#94a3b8", fontSize: "11px", marginTop: "2px" }}>
                              {new Date(log.sentAt).toLocaleString()}
                            </div>
                          </div>
                          <span
                            style={{
                              padding: "3px 8px",
                              borderRadius: "12px",
                              backgroundColor: log.status === "SENT" ? "#dcfce7" : "#fee2e2",
                              color: log.status === "SENT" ? "#15803d" : "#b91c1c",
                              fontWeight: 700,
                              fontSize: "11px",
                            }}
                          >
                            {log.status}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

              </div>
            ) : (
              /* =========================================================================
                 STANDARD ORDER DETAILS & RAW DATA INSPECTOR VIEW
              ========================================================================== */
              <div style={{ backgroundColor: "#ffffff", borderRadius: "8px", border: "1px solid #e2e8f0", padding: "24px" }}>
                <h3 style={{ fontSize: "17px", fontWeight: 700, margin: "0 0 16px 0", color: "#0f172a" }}>
                  Customer & Order Details
                </h3>

                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "16px", marginBottom: "20px" }}>
                  <div style={{ padding: "14px", backgroundColor: "#f8fafc", borderRadius: "6px", border: "1px solid #e2e8f0" }}>
                    <span style={{ fontSize: "11px", color: "#64748b", fontWeight: 700, textTransform: "uppercase", display: "block" }}>Customer</span>
                    <strong style={{ fontSize: "15px", color: "#0f172a" }}>{selectedOrder.customer?.displayName || "Guest Checkout"}</strong>
                    {selectedOrder.customer?.email && <div style={{ fontSize: "13px", color: "#64748b" }}>{selectedOrder.customer.email}</div>}
                    {selectedOrder.customer?.phone && <div style={{ fontSize: "13px", color: "#64748b" }}>{selectedOrder.customer.phone}</div>}
                  </div>

                  <div style={{ padding: "14px", backgroundColor: "#f8fafc", borderRadius: "6px", border: "1px solid #e2e8f0" }}>
                    <span style={{ fontSize: "11px", color: "#64748b", fontWeight: 700, textTransform: "uppercase", display: "block" }}>Order Financials</span>
                    <strong style={{ fontSize: "18px", color: "#008060" }}>
                      ${selectedOrder.totalPriceSet.shopMoney.amount} {selectedOrder.totalPriceSet.shopMoney.currencyCode}
                    </strong>
                    <div style={{ fontSize: "12px", color: "#64748b", marginTop: "4px" }}>
                      Placed on: {new Date(selectedOrder.createdAt).toLocaleString()}
                    </div>
                  </div>
                </div>

                <h4 style={{ fontSize: "14px", fontWeight: 700, color: "#0f172a", margin: "16px 0 8px 0" }}>
                  Raw GraphQL Order Data
                </h4>
                <pre style={{ margin: 0, fontSize: "12px", backgroundColor: "#0f172a", color: "#f8fafc", padding: "16px", borderRadius: "6px", maxHeight: "300px", overflowY: "auto" }}>
                  <code>{JSON.stringify(selectedOrder, null, 2)}</code>
                </pre>
              </div>
            )}

          </div>
        ) : (
          <div style={{ padding: "40px", textAlign: "center", color: "#64748b" }}>
            Select an order to view details.
          </div>
        )}

      </div>

      {/* HTML Email Preview Modal */}
      {previewModalOpen && (
        <div
          style={{
            position: "fixed",
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            backgroundColor: "rgba(0,0,0,0.6)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            zIndex: 9999,
            padding: "20px",
          }}
        >
          <div
            style={{
              backgroundColor: "#ffffff",
              borderRadius: "10px",
              width: "100%",
              maxWidth: "800px",
              maxHeight: "90vh",
              display: "flex",
              flexDirection: "column",
              boxShadow: "0 10px 25px rgba(0,0,0,0.2)",
              overflow: "hidden",
            }}
          >
            <div style={{ padding: "16px 20px", borderBottom: "1px solid #e2e8f0", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <strong style={{ fontSize: "16px", color: "#0f172a" }}>
                📧 Live Email HTML Preview
              </strong>
              <button
                type="button"
                onClick={() => setPreviewModalOpen(false)}
                style={{ background: "none", border: "none", fontSize: "20px", cursor: "pointer", color: "#64748b" }}
              >
                &times;
              </button>
            </div>

            <div style={{ padding: "16px", overflowY: "auto", flex: 1, backgroundColor: "#f1f5f9" }}>
              <div style={{ backgroundColor: "#ffffff", padding: "10px", borderRadius: "6px", marginBottom: "12px", fontSize: "12px", border: "1px solid #cbd5e1" }}>
                <div><strong>Subject:</strong> {computedSubject}</div>
                <div><strong>To:</strong> {recipientEmail}</div>
                {ccOption && <div><strong>CC:</strong> {ccOption}</div>}
                {bccEmail && <div><strong>BCC:</strong> {bccEmail}</div>}
              </div>

              <iframe
                title="Email Preview"
                srcDoc={previewHtml}
                style={{ width: "100%", minHeight: "500px", border: "none", borderRadius: "6px", backgroundColor: "#ffffff" }}
              />
            </div>

            <div style={{ padding: "14px 20px", borderTop: "1px solid #e2e8f0", display: "flex", justifyContent: "flex-end", gap: "10px" }}>
              <button
                type="button"
                onClick={() => setPreviewModalOpen(false)}
                style={{ padding: "8px 16px", borderRadius: "6px", border: "1px solid #cbd5e1", backgroundColor: "#ffffff", cursor: "pointer", fontWeight: 600, fontSize: "13px" }}
              >
                Close Preview
              </button>
              <button
                type="button"
                onClick={(e) => {
                  setPreviewModalOpen(false);
                  handleSendEmail(e);
                }}
                disabled={isSubmitting}
                style={{ padding: "8px 20px", borderRadius: "6px", border: "none", backgroundColor: "#008060", color: "#ffffff", cursor: "pointer", fontWeight: 600, fontSize: "13px" }}
              >
                Send Email Now
              </button>
            </div>
          </div>
        </div>
      )}

    </s-page>
  );
}

export function ErrorBoundary() {
  return boundary.error(useRouteError());
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
