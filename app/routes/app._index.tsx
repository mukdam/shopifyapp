import { useEffect } from "react";
import type {
  ActionFunctionArgs,
  HeadersFunction,
  LoaderFunctionArgs,
} from "react-router";
import { useFetcher, useLoaderData } from "react-router";
import { useAppBridge } from "@shopify/app-bridge-react";
import { authenticate } from "../shopify.server";
import { boundary } from "@shopify/shopify-app-react-router/server";

const SERVICE_HANDLE = "cpo-customization-service";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin } = await authenticate.admin(request);

  // Check if Customization Service product exists in Shopify Admin
  let serviceProduct: any = null;
  try {
    const response = await admin.graphql(
      `#graphql
      query getServiceProduct($handle: String!) {
        productByHandle(handle: $handle) {
          id
          title
          handle
          status
          variants(first: 1) {
            nodes {
              id
              price
            }
          }
        }
      }`,
      { variables: { handle: SERVICE_HANDLE } },
    );
    const responseJson = await response.json();
    serviceProduct = responseJson.data?.productByHandle;

    // Auto-create service product if not found
    if (!serviceProduct?.id) {
      const createResponse = await admin.graphql(
        `#graphql
        mutation createServiceProduct($input: ProductCreateInput!) {
          productCreate(product: $input) {
            product {
              id
              title
              handle
              variants(first: 1) {
                nodes {
                  id
                  price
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
            input: {
              title: "Customization & Tailoring Service",
              handle: SERVICE_HANDLE,
              productType: "Customization Service",
              vendor: "Custom Product Options",
              status: "ACTIVE",
              tags: ["cpo-service", "customization-fee", "hidden"],
              descriptionHtml:
                "<p>Tailoring and customization services for your selected outfit options (Stitched blouse, petticoat, accessories, etc.).</p>",
            },
          },
        },
      );
      const createJson = await createResponse.json();
      serviceProduct = createJson.data?.productCreate?.product;

      if (serviceProduct?.variants?.nodes?.[0]?.id) {
        const rawVariantId = serviceProduct.variants.nodes[0].id;
        await admin.graphql(
          `#graphql
          mutation updateServiceVariant($productId: ID!, $variants: [ProductVariantsBulkInput!]!) {
            productVariantsBulkUpdate(productId: $productId, variants: $variants) {
              productVariants {
                id
                price
              }
            }
          }`,
          {
            variables: {
              productId: serviceProduct.id,
              variants: [
                {
                  id: rawVariantId,
                  price: "1.00",
                  taxable: false,
                },
              ],
            },
          },
        );
      }
    }
  } catch (err) {
    console.warn("Service product check/create error:", err);
  }

  return {
    serviceProduct,
    isServiceProductActive: !!serviceProduct?.id,
    serviceVariantId: serviceProduct?.variants?.nodes?.[0]?.id?.replace("gid://shopify/ProductVariant/", "") || null,
  };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { admin } = await authenticate.admin(request);
  const formData = await request.formData();
  const intent = formData.get("intent");

  if (intent === "create_service_product") {
    try {
      // 1. Create service product if needed
      const createResponse = await admin.graphql(
        `#graphql
        mutation createServiceProduct($input: ProductCreateInput!) {
          productCreate(product: $input) {
            product {
              id
              title
              handle
              variants(first: 1) {
                nodes {
                  id
                  price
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
            input: {
              title: "Customization & Tailoring Service",
              handle: SERVICE_HANDLE,
              productType: "Customization Service",
              vendor: "Custom Product Options",
              status: "ACTIVE",
              tags: ["cpo-service", "customization-fee", "hidden"],
              descriptionHtml:
                "<p>Tailoring and customization services for your selected outfit options (Stitched blouse, petticoat, accessories, etc.).</p>",
            },
          },
        },
      );

      const createJson = await createResponse.json();
      const createdProduct = createJson.data?.productCreate?.product;

      if (!createdProduct || !createdProduct.variants?.nodes?.length) {
        const errors = createJson.data?.productCreate?.userErrors || [];
        return {
          intent: "create_service_product",
          success: false,
          errors,
        };
      }

      const rawVariantId = createdProduct.variants.nodes[0].id;

      // 2. Set price to 1.00 and no shipping
      await admin.graphql(
        `#graphql
        mutation updateServiceVariant($productId: ID!, $variants: [ProductVariantsBulkInput!]!) {
          productVariantsBulkUpdate(productId: $productId, variants: $variants) {
            productVariants {
              id
              price
            }
            userErrors {
              field
              message
            }
          }
        }`,
        {
          variables: {
            productId: createdProduct.id,
            variants: [
              {
                id: rawVariantId,
                price: "1.00",
                taxable: false,
              },
            ],
          },
        },
      );

      return {
        intent: "create_service_product",
        success: true,
        serviceVariantId: rawVariantId.replace("gid://shopify/ProductVariant/", ""),
      };
    } catch (err: any) {
      return {
        intent: "create_service_product",
        success: false,
        errors: [{ message: err.message || "Failed to create service product" }],
      };
    }
  }

  return { intent: "unknown", success: false, errors: [] };
};

export default function Index() {
  const { isServiceProductActive, serviceProduct, serviceVariantId } = useLoaderData<typeof loader>();
  const fetcher = useFetcher<typeof action>();
  const shopify = useAppBridge();

  const isSubmitting = fetcher.state !== "idle";

  useEffect(() => {
    if (fetcher.data?.success) {
      shopify.toast.show("Customization Service Product ready!");
    } else if (fetcher.data?.errors && fetcher.data.errors.length > 0) {
      shopify.toast.show(`Notice: ${fetcher.data.errors[0].message}`);
    }
  }, [fetcher.data, shopify]);

  const handleCreateService = () => {
    fetcher.submit({ intent: "create_service_product" }, { method: "POST" });
  };

  return (
    <s-page heading="Custom Product Options & Pricing Control Center">
      <s-button
        slot="primary-action"
        onClick={handleCreateService}
        disabled={isSubmitting}
      >
        {isServiceProductActive ? "Re-sync Service Product" : "Auto-Setup Service Product (1-Click)"}
      </s-button>

      {/* ----------------- SYSTEM STATUS OVERVIEW ----------------- */}
      <s-section heading="⚡ Real-Time System Status">
        <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: "16px" }}>
          {/* Card 1 */}
          <div style={{ padding: "16px", borderRadius: "8px", border: "1px solid #e1e3e5", backgroundColor: "#ffffff" }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
              <span style={{ fontSize: "13px", fontWeight: 600, color: "#6d7175" }}>UNIVERSAL PRICING</span>
              <span style={{
                padding: "2px 8px",
                borderRadius: "12px",
                fontSize: "12px",
                fontWeight: 700,
                backgroundColor: isServiceProductActive ? "#e4f8ed" : "#fbf1d0",
                color: isServiceProductActive ? "#108043" : "#8a6116",
              }}>
                {isServiceProductActive ? "READY (All Plans)" : "SETUP NEEDED"}
              </span>
            </div>
            <p style={{ margin: "8px 0 0 0", fontSize: "14px", fontWeight: 700, color: "#202223" }}>
              Basic / Shopify / Advanced Ready
            </p>
            <p style={{ margin: "4px 0 0 0", fontSize: "12px", color: "#6d7175" }}>
              Works on 100% of stores without requiring Shopify Plus.
            </p>
          </div>

          {/* Card 2 */}
          <div style={{ padding: "16px", borderRadius: "8px", border: "1px solid #e1e3e5", backgroundColor: "#ffffff" }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
              <span style={{ fontSize: "13px", fontWeight: 600, color: "#6d7175" }}>THEME EXTENSION</span>
              <span style={{ padding: "2px 8px", borderRadius: "12px", fontSize: "12px", fontWeight: 700, backgroundColor: "#e4f8ed", color: "#108043" }}>
                ENABLED (2.0)
              </span>
            </div>
            <p style={{ margin: "8px 0 0 0", fontSize: "14px", fontWeight: 700, color: "#202223" }}>
              Saree & Sherwani Customizer
            </p>
            <p style={{ margin: "4px 0 0 0", fontSize: "12px", color: "#6d7175" }}>
              Strictly renders when products are tagged with saree or sherwani.
            </p>
          </div>

          {/* Card 3 */}
          <div style={{ padding: "16px", borderRadius: "8px", border: "1px solid #e1e3e5", backgroundColor: "#ffffff" }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
              <span style={{ fontSize: "13px", fontWeight: 600, color: "#6d7175" }}>CART BUNDLE SYNC</span>
              <span style={{ padding: "2px 8px", borderRadius: "12px", fontSize: "12px", fontWeight: 700, backgroundColor: "#e4f8ed", color: "#108043" }}>
                LINKED
              </span>
            </div>
            <p style={{ margin: "8px 0 0 0", fontSize: "14px", fontWeight: 700, color: "#202223" }}>
              Parent-Child Auto Sync
            </p>
            <p style={{ margin: "4px 0 0 0", fontSize: "12px", color: "#6d7175" }}>
              Removing the garment from the cart automatically cleans up the tailoring fee.
            </p>
          </div>
        </div>
      </s-section>

      {/* ----------------- SERVICE PRODUCT DETAILS ----------------- */}
      <s-section heading="🛠️ Customization Service Product Configuration">
        <s-stack direction="block" gap="base">
          <s-paragraph>
            Paid customizations (e.g. Stitched Blouse +$25, Petticoat +$15) are dynamically calculated and bundled with the product during &quot;Add to Cart&quot;.
          </s-paragraph>

          <s-box padding="base" borderWidth="base" borderRadius="base" background="subdued">
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <div>
                <strong>Service Product Status:</strong>
                {isServiceProductActive ? (
                  <p style={{ margin: "4px 0 0 0", color: "#108043", fontSize: "13px" }}>
                    ✓ <strong>Customization &amp; Tailoring Service</strong> product is active (Variant ID: <code>{serviceVariantId}</code>).
                  </p>
                ) : (
                  <p style={{ margin: "4px 0 0 0", color: "#6d7175", fontSize: "13px" }}>
                    No service product found. Click &quot;Auto-Setup Service Product&quot; above to initialize it in 1 second.
                  </p>
                )}
              </div>
            </div>
          </s-box>
        </s-stack>
      </s-section>

      {/* ----------------- CONFIGURED COLLECTION OPTIONS ----------------- */}
      <s-section heading="👗 Active Collection Customizers">
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "16px" }}>
          {/* Saree Card */}
          <s-box padding="base" borderWidth="base" borderRadius="base" background="subdued">
            <h4 style={{ margin: "0 0 8px 0" }}>👘 Saree Collection (Tag: `saree` / `sarees`)</h4>
            <ul style={{ margin: 0, paddingLeft: "18px", fontSize: "13px", lineHeight: "1.6" }}>
              <li><strong>Fall &amp; Edging:</strong> Complimentary ($0.00) / No</li>
              <li><strong>Petticoat:</strong> Cotton (+$15), Satin (+$25), Shapewear (+$32)</li>
              <li><strong>Stitched Blouse:</strong> Standard (+$25), Custom (+$39), Padded (+$45)</li>
              <li><strong>Pre-Stitched Saree:</strong> Ready to Wear Pleats (+$20)</li>
              <li><strong>Submit Standard Size:</strong> 32 (XS) to 46 (4XL) + Size Chart Modal</li>
            </ul>
          </s-box>

          {/* Sherwani Card */}
          <s-box padding="base" borderWidth="base" borderRadius="base" background="subdued">
            <h4 style={{ margin: "0 0 8px 0" }}>🤵 Sherwani Collection (Tag: `sherwani`)</h4>
            <ul style={{ margin: 0, paddingLeft: "18px", fontSize: "13px", lineHeight: "1.6" }}>
              <li><strong>Bottom Style:</strong> Churidar ($0), Dhoti (+$25), Breeches (+$30), Salwar (+$20)</li>
              <li><strong>Matching Stole:</strong> Silk (+$35), Velvet (+$50), Royal Dupatta (+$65)</li>
              <li><strong>Matching Mojdi:</strong> Embroidered (+$45), Velvet (+$55) + Shoe Size</li>
              <li><strong>Matching Safa / Turban:</strong> Silk (+$40), Pre-Tied Royal Safa (+$60)</li>
              <li><strong>Submit Standard Size:</strong> 36 (XS) to 50 (4XL) + Size Chart Modal</li>
            </ul>
          </s-box>
        </div>
      </s-section>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};


