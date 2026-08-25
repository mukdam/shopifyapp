import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import crypto from "node:crypto";

// Secret key for HMAC signing (uses SHOPIFY_API_SECRET or fallback app secret)
const HMAC_SECRET = process.env.SHOPIFY_API_SECRET || "cpo_custom_pricing_secure_hmac_secret_key_2026";

// Official Server-Side Price Rules (Prevents customer tampering)
export const OFFICIAL_PRICE_TABLE: Record<string, number> = {
  // Saree Petticoat Options
  "No Petticoat": 0.0,
  "Matching Cotton Petticoat (+$15.00)": 15.0,
  "Matching Satin / Shimmer Petticoat (+$25.00)": 25.0,
  "Fish Cut / Silhouette Shapewear Petticoat (+$32.00)": 32.0,

  // Saree Blouse Stitching Options
  "Unstitched Blouse Piece (Included)": 0.0,
  "Standard Stitched Blouse (+$25.00)": 25.0,
  "Custom Made-to-Measure Blouse (+$39.00)": 39.0,
  "Padded Designer Blouse (+$45.00)": 45.0,

  // Pre-Stitched Saree
  "Standard Unstitched Saree": 0.0,
  "Pre-Stitched Pleats & Waist (Ready to Wear) (+$20.00)": 20.0,

  // Fall & Edging
  "Yes, Fall & Edging (Complimentary)": 0.0,
  "No, Saree as is": 0.0,

  // Sherwani Bottom Style
  "Matching Churidar (Included)": 0.0,
  "Dhoti Style Pants (+$25.00)": 25.0,
  "Breeches / Jodhpuri Trousers (+$30.00)": 30.0,
  "Classic Salwar Pants (+$20.00)": 20.0,

  // Sherwani Stole / Dupatta
  "No Stole": 0.0,
  "Matching Silk Stole (+$35.00)": 35.0,
  "Contrasting Velvet Stole (+$50.00)": 50.0,
  "Hand-Embroidered Royal Dupatta (+$65.00)": 65.0,

  // Sherwani Mojdi
  "No Mojdi": 0.0,
  "Matching Embroidered Mojdi (+$45.00)": 45.0,
  "Royal Velvet Mojdi (+$55.00)": 55.0,

  // Sherwani Safa / Turban
  "No Turban / Safa": 0.0,
  "Matching Silk Safa / Pagri (+$40.00)": 40.0,
  "Pre-Tied Royal Safa with Kalgi / Brooch (+$60.00)": 60.0,
};

/**
 * Computes SHA-256 HMAC Signature for price payload
 */
export function generatePriceSignature(
  variantId: string,
  basePrice: number,
  addonTotal: number,
  totalPrice: number,
  timestamp: number,
  secret: string = HMAC_SECRET,
): string {
  const payload = `${variantId}:${basePrice.toFixed(2)}:${addonTotal.toFixed(2)}:${totalPrice.toFixed(2)}:${timestamp}`;
  return crypto.createHmac("sha256", secret).update(payload).digest("hex");
}

/**
 * Validates HMAC Signature
 */
export function verifyPriceSignature(
  variantId: string,
  basePrice: number,
  addonTotal: number,
  totalPrice: number,
  timestamp: number,
  providedSignature: string,
  secret: string = HMAC_SECRET,
): boolean {
  // Disallow signatures older than 24 hours
  const now = Date.now();
  if (now - timestamp > 24 * 60 * 60 * 1000) {
    return false;
  }

  const expectedSignature = generatePriceSignature(
    variantId,
    basePrice,
    addonTotal,
    totalPrice,
    timestamp,
    secret,
  );

  return crypto.timingSafeEqual(
    Buffer.from(expectedSignature, "utf8"),
    Buffer.from(providedSignature, "utf8"),
  );
}

export const loader = async ({ request }: LoaderFunctionArgs) => {
  return new Response(JSON.stringify({ status: "Price signing API is active" }), {
    headers: { "Content-Type": "application/json" },
  });
};

export const action = async ({ request }: ActionFunctionArgs) => {
  // Enable CORS for storefront requests
  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "POST, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type",
      },
    });
  }

  try {
    const data = await request.json();
    const variantId = String(data.variantId || "");
    const rawBasePrice = parseFloat(data.basePrice || "0");
    const selectedOptions: string[] = Array.isArray(data.options) ? data.options : [];

    // Calculate verified add-on total server-side
    let verifiedAddonTotal = 0.0;
    const verifiedBreakdown: Array<{ name: string; price: number }> = [];

    for (const opt of selectedOptions) {
      if (opt && OFFICIAL_PRICE_TABLE[opt] !== undefined) {
        const cost = OFFICIAL_PRICE_TABLE[opt];
        verifiedAddonTotal += cost;
        if (cost > 0) {
          verifiedBreakdown.push({ name: opt, price: cost });
        }
      }
    }

    const basePrice = isNaN(rawBasePrice) ? 0 : rawBasePrice;
    const verifiedTotalPrice = basePrice + verifiedAddonTotal;
    const timestamp = Date.now();

    // Generate cryptographic signature
    const signature = generatePriceSignature(
      variantId,
      basePrice,
      verifiedAddonTotal,
      verifiedTotalPrice,
      timestamp,
    );

    return new Response(
      JSON.stringify({
        success: true,
        variantId,
        basePrice: basePrice.toFixed(2),
        verifiedAddonTotal: verifiedAddonTotal.toFixed(2),
        verifiedTotalPrice: verifiedTotalPrice.toFixed(2),
        verifiedBreakdown,
        timestamp,
        signature,
      }),
      {
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      },
    );
  } catch (error) {
    return new Response(
      JSON.stringify({
        success: false,
        error: error instanceof Error ? error.message : "Price signing failed",
      }),
      {
        status: 400,
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      },
    );
  }
};
