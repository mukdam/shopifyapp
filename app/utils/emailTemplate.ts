export interface SmtpConfig {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  password?: string;
  fromEmail: string;
  fromName: string;
  defaultCc?: string;
  defaultBcc?: string;
  defaultSubject?: string;
  defaultComments?: string;
}

export interface SelectedOptionItem {
  id: string;
  title: string;
  sku?: string | null;
  vendor?: string | null;
  vendorCatalogCode?: string | null;
  imageUrl?: string | null;
  status?: string | null;
  quantity: number;
  tax?: string | null;
  price: string;
  total: string;
  selectedAttributes: Array<{ key: string; value: string }>;
}

export interface OrderEmailPayload {
  orderId: string;
  orderName: string;
  orderCreatedAt?: string;
  customerName?: string;
  customerEmail?: string | null;
  customerPhone?: string | null;
  customerNotes?: string | null;
  recipientEmail: string;
  ccEmail?: string;
  bccEmail?: string;
  subject: string;
  comments?: string;
  sendProductDetails: boolean;
  sendWithImages: boolean;
  sendWithSelectedOptions: boolean;
  items: SelectedOptionItem[];
}

/**
 * Generate clean, responsive HTML email for Order & Custom Line Item Specifications.
 * Safe to run both on server and in client iframe preview.
 */
export function generateOrderEmailHtml(payload: OrderEmailPayload, shop: string) {
  const {
    orderName,
    orderCreatedAt,
    customerName,
    customerEmail,
    customerPhone,
    customerNotes,
    comments,
    sendProductDetails,
    sendWithImages,
    sendWithSelectedOptions,
    items,
  } = payload;

  const formattedDate = orderCreatedAt
    ? new Date(orderCreatedAt).toLocaleString()
    : new Date().toLocaleString();

  let itemsHtml = "";

  if (sendProductDetails && items && items.length > 0) {
    itemsHtml = items
      .map((item) => {
        let attributesHtml = "";
        if (sendWithSelectedOptions && item.selectedAttributes && item.selectedAttributes.length > 0) {
          const attrList = item.selectedAttributes
            .map((attr) => {
              const isLink = attr.value.startsWith("http") || attr.value.startsWith("data:");
              const valDisplay = isLink
                ? `<a href="${attr.value}" target="_blank" style="color: #2563eb; text-decoration: underline;">View Attached File / Image ↗</a>`
                : `<strong>${attr.value}</strong>`;
              return `<li style="margin-bottom: 4px; font-size: 12px; color: #1e293b;">
                <span style="color: #475569;">${attr.key}:</span> ${valDisplay}
              </li>`;
            })
            .join("");

          attributesHtml = `
            <div style="margin-top: 8px; padding: 8px 12px; background-color: #f8fafc; border-left: 3px solid #2563eb; border-radius: 4px;">
              <div style="font-size: 11px; font-weight: 700; color: #1e40af; text-transform: uppercase; margin-bottom: 4px;">
                📐 Custom Specifications & Measurements:
              </div>
              <ul style="margin: 0; padding-left: 16px;">
                ${attrList}
              </ul>
            </div>
          `;
        }

        const imageHtml =
          sendWithImages && item.imageUrl
            ? `<td style="padding: 10px; width: 60px; vertical-align: top;">
                <img src="${item.imageUrl}" alt="${item.title}" style="width: 55px; height: 55px; object-fit: cover; border-radius: 4px; border: 1px solid #e2e8f0;" />
               </td>`
            : "";

        return `
          <tr style="border-bottom: 1px solid #e2e8f0;">
            ${imageHtml}
            <td style="padding: 10px; vertical-align: top;">
              <div style="font-weight: 700; font-size: 13px; color: #0f172a;">${item.title}</div>
              ${item.sku ? `<div style="font-size: 11px; color: #64748b; margin-top: 2px;">SKU / Model: ${item.sku}</div>` : ""}
              ${item.vendor ? `<div style="font-size: 11px; color: #64748b;">Mfg: ${item.vendor}</div>` : ""}
              ${attributesHtml}
            </td>
            <td style="padding: 10px; vertical-align: top; text-align: center; font-size: 13px; font-weight: 600;">
              ${item.quantity}
            </td>
            <td style="padding: 10px; vertical-align: top; text-align: right; font-size: 13px; color: #475569;">
              ${item.price}
            </td>
            <td style="padding: 10px; vertical-align: top; text-align: right; font-size: 13px; font-weight: 700; color: #0f172a;">
              ${item.total}
            </td>
          </tr>
        `;
      })
      .join("");
  }

  return `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Order Specification - ${orderName}</title>
</head>
<body style="margin: 0; padding: 20px; background-color: #f1f5f9; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; color: #0f172a;">
  <div style="max-width: 680px; margin: 0 auto; background-color: #ffffff; border-radius: 8px; border: 1px solid #cbd5e1; overflow: hidden; box-shadow: 0 2px 6px rgba(0,0,0,0.05);">
    
    <!-- Top Header Bar -->
    <div style="background-color: #0f172a; color: #ffffff; padding: 20px 24px; display: flex; justify-content: space-between; align-items: center;">
      <div>
        <h1 style="margin: 0; font-size: 20px; font-weight: 700; color: #ffffff;">Order Specification</h1>
        <div style="font-size: 12px; color: #94a3b8; margin-top: 4px;">Store: ${shop}</div>
      </div>
      <div style="text-align: right;">
        <span style="display: inline-block; background-color: #2563eb; color: #ffffff; padding: 4px 12px; border-radius: 16px; font-size: 13px; font-weight: 700;">
          ${orderName}
        </span>
        <div style="font-size: 11px; color: #94a3b8; margin-top: 4px;">${formattedDate}</div>
      </div>
    </div>

    <!-- Main Content Container -->
    <div style="padding: 24px;">

      <!-- Comments to Manufacturer / Client -->
      ${
        comments && comments.trim() !== ""
          ? `
          <div style="margin-bottom: 20px; padding: 14px 16px; background-color: #eff6ff; border: 1px solid #bfdbfe; border-radius: 6px;">
            <div style="font-size: 12px; font-weight: 700; color: #1e40af; text-transform: uppercase; margin-bottom: 6px;">
              📝 Comments / Instructions:
            </div>
            <div style="font-size: 13px; color: #1e293b; line-height: 1.5; white-space: pre-wrap;">${comments}</div>
          </div>
        `
          : ""
      }

      <!-- Order & Customer Summary Box -->
      <div style="margin-bottom: 20px; padding: 14px 16px; background-color: #f8fafc; border: 1px solid #e2e8f0; border-radius: 6px;">
        <table style="width: 100%; border-collapse: collapse; font-size: 13px;">
          <tr>
            <td style="width: 50%; vertical-align: top; padding-right: 12px;">
              <strong style="color: #475569; font-size: 11px; text-transform: uppercase; display: block; margin-bottom: 4px;">Customer Info</strong>
              <div style="font-weight: 600; color: #0f172a;">${customerName || "Guest Checkout"}</div>
              ${customerEmail ? `<div style="color: #64748b; font-size: 12px; margin-top: 2px;">${customerEmail}</div>` : ""}
              ${customerPhone ? `<div style="color: #64748b; font-size: 12px;">${customerPhone}</div>` : ""}
            </td>
            <td style="width: 50%; vertical-align: top; padding-left: 12px; border-left: 1px solid #e2e8f0;">
              <strong style="color: #475569; font-size: 11px; text-transform: uppercase; display: block; margin-bottom: 4px;">Order Summary</strong>
              <div style="color: #0f172a;"><strong>Order ID:</strong> ${orderName}</div>
              <div style="color: #64748b; font-size: 12px; margin-top: 2px;"><strong>Total Items:</strong> ${items.reduce((sum, it) => sum + it.quantity, 0)}</div>
            </td>
          </tr>
        </table>
      </div>

      <!-- Customer Notes (if any) -->
      ${
        customerNotes && customerNotes.trim() !== ""
          ? `
          <div style="margin-bottom: 20px; padding: 12px 16px; background-color: #fffbeb; border: 1px solid #fef3c7; border-radius: 6px;">
            <div style="font-size: 11px; font-weight: 700; color: #b45309; text-transform: uppercase; margin-bottom: 4px;">
              📌 Customer Notes:
            </div>
            <div style="font-size: 13px; color: #78350f; line-height: 1.4;">${customerNotes}</div>
          </div>
        `
          : ""
      }

      <!-- Line Items & Custom Specifications Table -->
      ${
        sendProductDetails && itemsHtml
          ? `
          <div style="margin-top: 20px;">
            <div style="font-size: 13px; font-weight: 700; color: #0f172a; margin-bottom: 10px; text-transform: uppercase; letter-spacing: 0.5px;">
              Products & Custom Specifications
            </div>
            <table style="width: 100%; border-collapse: collapse; background-color: #ffffff; border: 1px solid #e2e8f0; border-radius: 6px; overflow: hidden;">
              <thead>
                <tr style="background-color: #f1f5f9; border-bottom: 2px solid #cbd5e1; font-size: 11px; text-transform: uppercase; color: #475569; text-align: left;">
                  ${sendWithImages ? '<th style="padding: 10px; width: 60px;">Image</th>' : ""}
                  <th style="padding: 10px;">Product & Options</th>
                  <th style="padding: 10px; text-align: center; width: 60px;">Qty</th>
                  <th style="padding: 10px; text-align: right; width: 80px;">Price</th>
                  <th style="padding: 10px; text-align: right; width: 80px;">Total</th>
                </tr>
              </thead>
              <tbody>
                ${itemsHtml}
              </tbody>
            </table>
          </div>
        `
          : ""
      }

    </div>

    <!-- Footer -->
    <div style="background-color: #f8fafc; border-top: 1px solid #e2e8f0; padding: 16px 24px; text-align: center; font-size: 11px; color: #94a3b8;">
      Generated automatically by Shopify Order Management • ${shop}
    </div>

  </div>
</body>
</html>
  `;
}
