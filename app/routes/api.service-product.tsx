import type { LoaderFunctionArgs, ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";

const SERVICE_HANDLE = "cpo-customization-service";

/**
 * Ensures the Customization Service product exists in the merchant store.
 * Returns the variant ID to be used by the storefront for paid add-on cart bundling.
 */
async function getOrCreateServiceProduct(admin: any) {
  // 1. Query for existing service product by handle
  const queryResponse = await admin.graphql(
    `#graphql
    query getServiceProduct($handle: String!) {
      productByHandle(handle: $handle) {
        id
        title
        status
        variants(first: 1) {
          nodes {
            id
            price
          }
        }
      }
    }`,
    {
      variables: { handle: SERVICE_HANDLE },
    }
  );

  const queryJson = await queryResponse.json();
  const existingProduct = queryJson.data?.productByHandle;

  if (existingProduct && existingProduct.variants?.nodes?.length > 0) {
    const variantId = existingProduct.variants.nodes[0].id.replace(
      "gid://shopify/ProductVariant/",
      ""
    );
    return {
      productId: existingProduct.id,
      variantId,
      fullVariantId: existingProduct.variants.nodes[0].id,
      price: existingProduct.variants.nodes[0].price,
      created: false,
    };
  }

  // 2. Create the service product if it does not exist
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
    }
  );

  const createJson = await createResponse.json();
  const createdProduct = createJson.data?.productCreate?.product;

  if (!createdProduct || !createdProduct.variants?.nodes?.length) {
    const errors = createJson.data?.productCreate?.userErrors || [];
    throw new Error(
      errors.length > 0
        ? errors[0].message
        : "Failed to create service product in Shopify Admin"
    );
  }

  const rawVariantId = createdProduct.variants.nodes[0].id;

  // 3. Set price to 1.00 and disable shipping requirement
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
    }
  );

  const variantId = rawVariantId.replace("gid://shopify/ProductVariant/", "");

  return {
    productId: createdProduct.id,
    variantId,
    fullVariantId: rawVariantId,
    price: "1.00",
    created: true,
  };
}

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin } = await authenticate.admin(request);
  try {
    const serviceInfo = await getOrCreateServiceProduct(admin);
    return new Response(JSON.stringify({ success: true, serviceInfo }), {
      headers: { "Content-Type": "application/json" },
    });
  } catch (error: any) {
    return new Response(
      JSON.stringify({ success: false, error: error.message }),
      {
        status: 500,
        headers: { "Content-Type": "application/json" },
      }
    );
  }
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { admin } = await authenticate.admin(request);
  try {
    const serviceInfo = await getOrCreateServiceProduct(admin);
    return new Response(JSON.stringify({ success: true, serviceInfo }), {
      headers: { "Content-Type": "application/json" },
    });
  } catch (error: any) {
    return new Response(
      JSON.stringify({ success: false, error: error.message }),
      {
        status: 500,
        headers: { "Content-Type": "application/json" },
      }
    );
  }
};
