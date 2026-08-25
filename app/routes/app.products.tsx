import { useState, useEffect } from "react";
import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useLoaderData, useFetcher, useRouteError } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { useAppBridge } from "@shopify/app-bridge-react";
import { authenticate } from "../shopify.server";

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

// ---------------------------------------------------------------------------
// 1. LOADER: Server-side data fetching from Shopify Admin GraphQL API
// ---------------------------------------------------------------------------
export const loader = async ({ request }: LoaderFunctionArgs) => {
  // authenticate.admin(request) validates the session token and generates the Admin GraphQL client
  const { admin } = await authenticate.admin(request);

  // admin.graphql() executes a GraphQL Query against Shopify
  const response = await admin.graphql(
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

  const responseJson = await response.json();
  const products: ProductNode[] =
    responseJson.data?.products?.edges?.map(
      (edge: { node: ProductNode }) => edge.node,
    ) ?? [];

  return {
    products,
    rawQueryResponse: responseJson,
  };
};

// ---------------------------------------------------------------------------
// 2. ACTION: Server-side mutation handler (Create, Update, Archive)
// ---------------------------------------------------------------------------
export const action = async ({ request }: ActionFunctionArgs) => {
  const { admin } = await authenticate.admin(request);
  const formData = await request.formData();
  const intent = formData.get("intent");

  // --- A. CREATE PRODUCT ---
  if (intent === "create") {
    const title = (formData.get("title") as string) || "";
    const description = (formData.get("description") as string) || "";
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
              description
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

    const responseJson = await response.json();
    const userErrors: UserError[] = responseJson.data?.productCreate?.userErrors || [];
    const createdProduct = responseJson.data?.productCreate?.product;

    // If initial price was provided and product was created, update variant price
    if (createdProduct && price && userErrors.length === 0) {
      const defaultVariantId = createdProduct.variants?.edges[0]?.node?.id;
      if (defaultVariantId) {
        await admin.graphql(
          `#graphql
            mutation updateProductVariantPrice($productId: ID!, $variants: [ProductVariantsBulkInput!]!) {
              productVariantsBulkUpdate(productId: $productId, variants: $variants) {
                userErrors {
                  field
                  message
                }
              }
            }`,
          {
            variables: {
              productId: createdProduct.id,
              variants: [{ id: defaultVariantId, price }],
            },
          },
        );
      }
    }

    return {
      intent: "create",
      success: userErrors.length === 0 && !!createdProduct,
      errors: userErrors,
      product: createdProduct,
    };
  }

  // --- B. EDIT / UPDATE PRODUCT ---
  if (intent === "update") {
    const id = formData.get("id") as string;
    const title = formData.get("title") as string;
    const handle = formData.get("handle") as string;
    const description = formData.get("description") as string;
    const status = formData.get("status") as string;

    const response = await admin.graphql(
      `#graphql
        mutation productUpdate($product: ProductUpdateInput!) {
          productUpdate(product: $product) {
            product {
              id
              title
              handle
              status
              description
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

    const responseJson = await response.json();
    const userErrors: UserError[] = responseJson.data?.productUpdate?.userErrors || [];
    const updatedProduct = responseJson.data?.productUpdate?.product;

    return {
      intent: "update",
      success: userErrors.length === 0 && !!updatedProduct,
      errors: userErrors,
      product: updatedProduct,
    };
  }

  // --- C. ARCHIVE PRODUCT ---
  if (intent === "archive") {
    const id = formData.get("id") as string;

    const response = await admin.graphql(
      `#graphql
        mutation productArchive($product: ProductUpdateInput!) {
          productUpdate(product: $product) {
            product {
              id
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
            status: "ARCHIVED",
          },
        },
      },
    );

    const responseJson = await response.json();
    const userErrors: UserError[] = responseJson.data?.productUpdate?.userErrors || [];

    return {
      intent: "archive",
      success: userErrors.length === 0,
      errors: userErrors,
      productId: id,
    };
  }

  return {
    intent: "unknown",
    success: false,
    errors: [{ field: [], message: "Unknown action intent" }] as UserError[],
  };
};

// ---------------------------------------------------------------------------
// 3. REACT ROUTER VIEW COMPONENT
// ---------------------------------------------------------------------------
export default function ProductsPage() {
  const { products } = useLoaderData<typeof loader>();
  const fetcher = useFetcher<typeof action>();
  const shopify = useAppBridge();

  const [selectedProductId, setSelectedProductId] = useState<string | null>(
    products.length > 0 ? products[0].id : null,
  );
  const [activeModal, setActiveModal] = useState<"create" | "edit" | null>(null);
  const [showLearningGuide, setShowLearningGuide] = useState<boolean>(false);

  // Form states for Create / Edit
  const [formTitle, setFormTitle] = useState("");
  const [formHandle, setFormHandle] = useState("");
  const [formDescription, setFormDescription] = useState("");
  const [formStatus, setFormStatus] = useState("ACTIVE");
  const [formPrice, setFormPrice] = useState("19.99");

  const selectedProduct = products.find((p) => p.id === selectedProductId) || products[0];

  const isSubmitting = fetcher.state !== "idle";

  // Handle toast notifications & state updates when fetcher action returns
  useEffect(() => {
    if (fetcher.data) {
      if (fetcher.data.success) {
        if (fetcher.data.intent === "create") {
          shopify.toast.show("Product created in Shopify store!");
          setActiveModal(null);
          if (fetcher.data.product?.id) {
            setSelectedProductId(fetcher.data.product.id);
          }
        } else if (fetcher.data.intent === "update") {
          shopify.toast.show("Product updated successfully!");
          setActiveModal(null);
        } else if (fetcher.data.intent === "archive") {
          shopify.toast.show("Product archived in Shopify store!");
        }
      } else if (fetcher.data.errors && fetcher.data.errors.length > 0) {
        shopify.toast.show(`Error: ${fetcher.data.errors[0].message}`, { isError: true });
      }
    }
  }, [fetcher.data, shopify]);

  const openCreateModal = () => {
    setFormTitle("");
    setFormHandle("");
    setFormDescription("");
    setFormStatus("ACTIVE");
    setFormPrice("19.99");
    setActiveModal("create");
  };

  const openEditModal = (product: ProductNode) => {
    setFormTitle(product.title);
    setFormHandle(product.handle);
    setFormDescription(product.description || "");
    setFormStatus(product.status);
    setActiveModal("edit");
  };

  const handleArchive = (productId: string) => {
    if (confirm("Are you sure you want to archive this product in Shopify?")) {
      fetcher.submit(
        { intent: "archive", id: productId },
        { method: "POST" },
      );
    }
  };

  const handleCreateSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    fetcher.submit(
      {
        intent: "create",
        title: formTitle,
        description: formDescription,
        status: formStatus,
        price: formPrice,
      },
      { method: "POST" },
    );
  };

  const handleEditSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedProduct) return;
    fetcher.submit(
      {
        intent: "update",
        id: selectedProduct.id,
        title: formTitle,
        handle: formHandle,
        description: formDescription,
        status: formStatus,
      },
      { method: "POST" },
    );
  };

  const getStatusBadge = (status: string) => {
    let bg = "#f1f2f3";
    let color = "#6d7175";
    let border = "#d2d5d8";

    if (status === "ACTIVE") {
      bg = "#e4f8ed";
      color = "#108043";
      border = "#aee9d1";
    } else if (status === "DRAFT") {
      bg = "#fbf1d0";
      color = "#8a6116";
      border = "#fad87f";
    }

    return (
      <span
        style={{
          padding: "2px 8px",
          borderRadius: "12px",
          fontSize: "12px",
          fontWeight: 600,
          backgroundColor: bg,
          color,
          border: `1px solid ${border}`,
        }}
      >
        {status}
      </span>
    );
  };

  return (
    <s-page heading="Products (Shopify Source of Truth)">
      <s-button slot="primary-action" onClick={openCreateModal}>
        Create Product
      </s-button>

      <s-button
        slot="secondary-action"
        onClick={() => setShowLearningGuide(!showLearningGuide)}
      >
        {showLearningGuide ? "Hide Learning Guide" : "Architecture & Learning Guide"}
      </s-button>

      {/* ----------------- ARCHITECTURE & LEARNING GUIDE ----------------- */}
      {showLearningGuide && (
        <s-section heading="📚 Real Shopify Product Flow & Core Concepts">
          <s-stack direction="block" gap="base">
            <s-paragraph>
              <strong>Architecture Flow:</strong> Browser (React Router) → <code>loader/action</code> →{" "}
              <code>authenticate.admin(request)</code> → <code>admin.graphql()</code> →{" "}
              Shopify Admin API → Shopify Store.
            </s-paragraph>

            <s-box padding="base" borderWidth="base" borderRadius="base" background="subdued">
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "12px" }}>
                <div>
                  <strong>1. loader:</strong> Server-side <code>GET</code> handler that fetches live products from Shopify before rendering the page.
                </div>
                <div>
                  <strong>2. action:</strong> Server-side <code>POST</code> handler that executes GraphQL mutations (Create, Update, Archive).
                </div>
                <div>
                  <strong>3. authenticate.admin:</strong> Verifies App Bridge session tokens and returns the authenticated GraphQL client.
                </div>
                <div>
                  <strong>4. admin.graphql():</strong> Built-in client with auto-injected shop credentials, rate-limiting, and API versioning.
                </div>
                <div>
                  <strong>5. GraphQL Mutation:</strong> Performs write operations (<code>productCreate</code>, <code>productUpdate</code>).
                </div>
                <div>
                  <strong>6. Shopify userErrors:</strong> Array returned by Shopify on business validation failures (e.g. invalid handle, missing title).
                </div>
              </div>
            </s-box>
          </s-stack>
        </s-section>
      )}

      {/* ----------------- ERROR NOTIFICATION BANNER ----------------- */}
      {fetcher.data?.errors && fetcher.data.errors.length > 0 && (
        <s-section heading="Validation Notice">
          <s-box padding="base" borderWidth="base" borderRadius="base" background="subdued">
            <div style={{ color: "#d82c0d" }}>
              <strong>Shopify returned userErrors:</strong>
              <ul style={{ margin: "4px 0 0 16px" }}>
                {fetcher.data.errors.map((err, i) => (
                  <li key={i}>
                    {err.field ? `${err.field.join(".")}: ` : ""}
                    {err.message}
                  </li>
                ))}
              </ul>
            </div>
          </s-box>
        </s-section>
      )}

      {/* ----------------- CREATE PRODUCT MODAL / FORM ----------------- */}
      {activeModal === "create" && (
        <s-section heading="Create New Product in Shopify">
          <form onSubmit={handleCreateSubmit}>
            <s-stack direction="block" gap="base">
              <div>
                <label htmlFor="create-title" style={{ display: "block", fontSize: "13px", fontWeight: 600, marginBottom: "4px" }}>
                  Product Title *
                </label>
                <input
                  id="create-title"
                  type="text"
                  required
                  value={formTitle}
                  onChange={(e) => setFormTitle(e.target.value)}
                  placeholder="e.g. Premium Silk Scarf"
                  style={{
                    width: "100%",
                    padding: "8px 12px",
                    borderRadius: "6px",
                    border: "1px solid #c9cccf",
                    fontSize: "14px",
                    boxSizing: "border-box",
                  }}
                />
              </div>

              <div>
                <label htmlFor="create-description" style={{ display: "block", fontSize: "13px", fontWeight: 600, marginBottom: "4px" }}>
                  Description
                </label>
                <textarea
                  id="create-description"
                  rows={3}
                  value={formDescription}
                  onChange={(e) => setFormDescription(e.target.value)}
                  placeholder="Product description..."
                  style={{
                    width: "100%",
                    padding: "8px 12px",
                    borderRadius: "6px",
                    border: "1px solid #c9cccf",
                    fontSize: "14px",
                    boxSizing: "border-box",
                  }}
                />
              </div>

              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "12px" }}>
                <div>
                  <label htmlFor="create-price" style={{ display: "block", fontSize: "13px", fontWeight: 600, marginBottom: "4px" }}>
                    Price ($)
                  </label>
                  <input
                    id="create-price"
                    type="number"
                    step="0.01"
                    value={formPrice}
                    onChange={(e) => setFormPrice(e.target.value)}
                    style={{
                      width: "100%",
                      padding: "8px 12px",
                      borderRadius: "6px",
                      border: "1px solid #c9cccf",
                      fontSize: "14px",
                      boxSizing: "border-box",
                    }}
                  />
                </div>

                <div>
                  <label htmlFor="create-status" style={{ display: "block", fontSize: "13px", fontWeight: 600, marginBottom: "4px" }}>
                    Status
                  </label>
                  <select
                    id="create-status"
                    value={formStatus}
                    onChange={(e) => setFormStatus(e.target.value)}
                    style={{
                      width: "100%",
                      padding: "8px 12px",
                      borderRadius: "6px",
                      border: "1px solid #c9cccf",
                      fontSize: "14px",
                      boxSizing: "border-box",
                    }}
                  >
                    <option value="ACTIVE">ACTIVE</option>
                    <option value="DRAFT">DRAFT</option>
                    <option value="ARCHIVED">ARCHIVED</option>
                  </select>
                </div>
              </div>

              <s-stack direction="inline" gap="base">
                <button
                  type="submit"
                  disabled={isSubmitting || !formTitle}
                  style={{
                    padding: "8px 16px",
                    backgroundColor: "#008060",
                    color: "#ffffff",
                    border: "none",
                    borderRadius: "6px",
                    cursor: isSubmitting ? "not-allowed" : "pointer",
                    fontWeight: 600,
                  }}
                >
                  {isSubmitting ? "Creating in Shopify..." : "Save Product to Shopify"}
                </button>
                <button
                  type="button"
                  onClick={() => setActiveModal(null)}
                  style={{
                    padding: "8px 16px",
                    backgroundColor: "#ffffff",
                    color: "#202223",
                    border: "1px solid #c9cccf",
                    borderRadius: "6px",
                    cursor: "pointer",
                  }}
                >
                  Cancel
                </button>
              </s-stack>
            </s-stack>
          </form>
        </s-section>
      )}

      {/* ----------------- EDIT PRODUCT MODAL / FORM ----------------- */}
      {activeModal === "edit" && selectedProduct && (
        <s-section heading={`Edit Product: ${selectedProduct.title}`}>
          <form onSubmit={handleEditSubmit}>
            <s-stack direction="block" gap="base">
              <div>
                <label htmlFor="edit-title" style={{ display: "block", fontSize: "13px", fontWeight: 600, marginBottom: "4px" }}>
                  Product Title *
                </label>
                <input
                  id="edit-title"
                  type="text"
                  required
                  value={formTitle}
                  onChange={(e) => setFormTitle(e.target.value)}
                  style={{
                    width: "100%",
                    padding: "8px 12px",
                    borderRadius: "6px",
                    border: "1px solid #c9cccf",
                    fontSize: "14px",
                    boxSizing: "border-box",
                  }}
                />
              </div>

              <div>
                <label htmlFor="edit-handle" style={{ display: "block", fontSize: "13px", fontWeight: 600, marginBottom: "4px" }}>
                  Handle (URL Slug)
                </label>
                <input
                  id="edit-handle"
                  type="text"
                  value={formHandle}
                  onChange={(e) => setFormHandle(e.target.value)}
                  placeholder="e.g. my-product-handle"
                  style={{
                    width: "100%",
                    padding: "8px 12px",
                    borderRadius: "6px",
                    border: "1px solid #c9cccf",
                    fontSize: "14px",
                    boxSizing: "border-box",
                  }}
                />
              </div>

              <div>
                <label htmlFor="edit-description" style={{ display: "block", fontSize: "13px", fontWeight: 600, marginBottom: "4px" }}>
                  Description
                </label>
                <textarea
                  id="edit-description"
                  rows={3}
                  value={formDescription}
                  onChange={(e) => setFormDescription(e.target.value)}
                  style={{
                    width: "100%",
                    padding: "8px 12px",
                    borderRadius: "6px",
                    border: "1px solid #c9cccf",
                    fontSize: "14px",
                    boxSizing: "border-box",
                  }}
                />
              </div>

              <div>
                <label htmlFor="edit-status" style={{ display: "block", fontSize: "13px", fontWeight: 600, marginBottom: "4px" }}>
                  Status
                </label>
                <select
                  id="edit-status"
                  value={formStatus}
                  onChange={(e) => setFormStatus(e.target.value)}
                  style={{
                    width: "100%",
                    padding: "8px 12px",
                    borderRadius: "6px",
                    border: "1px solid #c9cccf",
                    fontSize: "14px",
                    boxSizing: "border-box",
                  }}
                >
                  <option value="ACTIVE">ACTIVE</option>
                  <option value="DRAFT">DRAFT</option>
                  <option value="ARCHIVED">ARCHIVED</option>
                </select>
              </div>

              <s-stack direction="inline" gap="base">
                <button
                  type="submit"
                  disabled={isSubmitting || !formTitle}
                  style={{
                    padding: "8px 16px",
                    backgroundColor: "#008060",
                    color: "#ffffff",
                    border: "none",
                    borderRadius: "6px",
                    cursor: isSubmitting ? "not-allowed" : "pointer",
                    fontWeight: 600,
                  }}
                >
                  {isSubmitting ? "Saving Changes..." : "Update in Shopify"}
                </button>
                <button
                  type="button"
                  onClick={() => setActiveModal(null)}
                  style={{
                    padding: "8px 16px",
                    backgroundColor: "#ffffff",
                    color: "#202223",
                    border: "1px solid #c9cccf",
                    borderRadius: "6px",
                    cursor: "pointer",
                  }}
                >
                  Cancel
                </button>
              </s-stack>
            </s-stack>
          </form>
        </s-section>
      )}

      {/* ----------------- PRODUCT LIST ----------------- */}
      <s-section heading={`Store Products (${products.length})`}>
        {products.length === 0 ? (
          <s-box padding="base">
            <s-paragraph>
              No products found in your Shopify store. Click &quot;Create Product&quot; above to add your first product directly to Shopify!
            </s-paragraph>
          </s-box>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
            {products.map((product) => {
              const isSelected = product.id === selectedProductId;
              const firstVariant = product.variants?.edges[0]?.node;

              return (
                <div
                  key={product.id}
                  style={{
                    padding: "12px 16px",
                    borderRadius: "8px",
                    border: isSelected ? "2px solid #008060" : "1px solid #e1e3e5",
                    backgroundColor: isSelected ? "#f6fdf9" : "#ffffff",
                    transition: "all 0.15s ease",
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                    }}
                  >
                    <button
                      type="button"
                      onClick={() => setSelectedProductId(product.id)}
                      style={{
                        background: "none",
                        border: "none",
                        padding: 0,
                        textAlign: "left",
                        cursor: "pointer",
                        fontWeight: 600,
                        fontSize: "15px",
                        color: "#202223",
                      }}
                    >
                      {product.title}
                    </button>
                    <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                      {getStatusBadge(product.status)}
                    </div>
                  </div>

                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      marginTop: "8px",
                    }}
                  >
                    <div
                      style={{
                        display: "flex",
                        gap: "16px",
                        fontSize: "13px",
                        color: "#5c5f62",
                      }}
                    >
                      <span>
                        <strong>Handle:</strong> {product.handle}
                      </span>
                      {firstVariant && (
                        <span>
                          <strong>Price:</strong> ${firstVariant.price}
                        </span>
                      )}
                      <span>
                        <strong>Inventory:</strong> {product.totalInventory ?? "N/A"}
                      </span>
                    </div>

                    <div style={{ display: "flex", gap: "6px" }}>
                      <button
                        type="button"
                        onClick={() => openEditModal(product)}
                        style={{
                          padding: "4px 10px",
                          fontSize: "12px",
                          borderRadius: "4px",
                          border: "1px solid #c9cccf",
                          backgroundColor: "#ffffff",
                          cursor: "pointer",
                        }}
                      >
                        Edit
                      </button>

                      {product.status !== "ARCHIVED" && (
                        <button
                          type="button"
                          onClick={() => handleArchive(product.id)}
                          style={{
                            padding: "4px 10px",
                            fontSize: "12px",
                            borderRadius: "4px",
                            border: "1px solid #d2d5d8",
                            backgroundColor: "#f6f6f7",
                            color: "#6d7175",
                            cursor: "pointer",
                          }}
                        >
                          Archive
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </s-section>

      {/* ----------------- PRODUCT DETAILS (ASIDE) ----------------- */}
      {selectedProduct ? (
        <s-section slot="aside" heading="Product Details (Shopify GraphQL)">
          <s-stack direction="block" gap="base">
            <s-box padding="base" borderWidth="base" borderRadius="base" background="subdued">
              <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
                <div>
                  <span style={{ fontSize: "12px", color: "#6d7175", display: "block" }}>
                    PRODUCT TITLE
                  </span>
                  <strong style={{ fontSize: "16px" }}>{selectedProduct.title}</strong>
                </div>

                <div>
                  <span style={{ fontSize: "12px", color: "#6d7175", display: "block" }}>
                    SHOPIFY GID
                  </span>
                  <code style={{ fontSize: "12px", wordBreak: "break-all" }}>
                    {selectedProduct.id}
                  </code>
                </div>

                <div>
                  <span style={{ fontSize: "12px", color: "#6d7175", display: "block" }}>
                    HANDLE
                  </span>
                  <span>{selectedProduct.handle}</span>
                </div>

                <div>
                  <span style={{ fontSize: "12px", color: "#6d7175", display: "block" }}>
                    DESCRIPTION
                  </span>
                  <span style={{ fontSize: "13px" }}>
                    {selectedProduct.description || "No description provided."}
                  </span>
                </div>

                <div>
                  <span style={{ fontSize: "12px", color: "#6d7175", display: "block" }}>
                    VARIANTS ({selectedProduct.variants.edges.length})
                  </span>
                  <div style={{ marginTop: "4px" }}>
                    {selectedProduct.variants.edges.map((variantEdge, i) => (
                      <div
                        key={variantEdge.node.id}
                        style={{
                          fontSize: "12px",
                          padding: "4px 8px",
                          backgroundColor: "#ffffff",
                          borderRadius: "4px",
                          marginBottom: "4px",
                          border: "1px solid #e1e3e5",
                        }}
                      >
                        <strong>Variant {i + 1}:</strong> {variantEdge.node.title} | Price: $
                        {variantEdge.node.price}
                        {variantEdge.node.sku ? ` | SKU: ${variantEdge.node.sku}` : ""}
                      </div>
                    ))}
                  </div>
                </div>

                <div>
                  <span style={{ fontSize: "12px", color: "#6d7175", display: "block" }}>
                    CREATED AT
                  </span>
                  <span style={{ fontSize: "12px" }}>
                    {new Date(selectedProduct.createdAt).toLocaleString()}
                  </span>
                </div>
              </div>
            </s-box>

            <s-heading>Live GraphQL Data</s-heading>
            <s-box padding="base" borderWidth="base" borderRadius="base" background="subdued">
              <pre
                style={{
                  margin: 0,
                  fontSize: "11px",
                  whiteSpace: "pre-wrap",
                  wordBreak: "break-word",
                  maxHeight: "220px",
                  overflowY: "auto",
                }}
              >
                <code>{JSON.stringify(selectedProduct, null, 2)}</code>
              </pre>
            </s-box>
          </s-stack>
        </s-section>
      ) : (
        <s-section slot="aside" heading="Product Details">
          <s-paragraph>Select a product to inspect its live GraphQL data.</s-paragraph>
        </s-section>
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
