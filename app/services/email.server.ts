import nodemailer from "nodemailer";
import prisma from "../db.server";
import {
  generateOrderEmailHtml,
  type SmtpConfig,
  type OrderEmailPayload,
} from "../utils/emailTemplate";

export * from "../utils/emailTemplate";

/**
 * Retrieve SMTP configuration for a given shop domain.
 */
export async function getSmtpSetting(shop: string) {
  return await prisma.smtpSetting.findUnique({
    where: { shop },
  });
}

/**
 * Save or update SMTP configuration for a shop domain.
 */
export async function saveSmtpSetting(
  shop: string,
  data: {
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
  },
) {
  const existing = await prisma.smtpSetting.findUnique({
    where: { shop },
  });

  const updateData: Record<string, unknown> = {
    host: data.host.trim(),
    port: Number(data.port) || 587,
    secure: Boolean(data.secure),
    user: data.user.trim(),
    fromEmail: data.fromEmail.trim(),
    fromName: data.fromName.trim(),
    defaultCc: data.defaultCc ? data.defaultCc.trim() : "",
    defaultBcc: data.defaultBcc ? data.defaultBcc.trim() : "",
    defaultSubject: data.defaultSubject ? data.defaultSubject.trim() : "Order Specification - {order_name}",
    defaultComments: data.defaultComments ? data.defaultComments.trim() : "",
  };

  // Only update password if a new non-empty password is provided
  if (data.password && data.password.trim() !== "") {
    updateData.password = data.password.trim();
  }

  if (existing) {
    return await prisma.smtpSetting.update({
      where: { shop },
      data: updateData,
    });
  } else {
    return await prisma.smtpSetting.create({
      data: {
        shop,
        host: updateData.host as string,
        port: updateData.port as number,
        secure: updateData.secure as boolean,
        user: updateData.user as string,
        password: (data.password || "").trim(),
        fromEmail: updateData.fromEmail as string,
        fromName: updateData.fromName as string,
        defaultCc: updateData.defaultCc as string,
        defaultBcc: updateData.defaultBcc as string,
        defaultSubject: updateData.defaultSubject as string,
        defaultComments: updateData.defaultComments as string,
      },
    });
  }
}

/**
 * Test SMTP connection and dispatch a diagnostic test email.
 */
export async function testSmtpConnection(
  config: SmtpConfig,
  testRecipient: string,
) {
  if (!config.host || !config.user || !config.fromEmail) {
    throw new Error("Missing required SMTP configuration (Host, Username, and From Email are required).");
  }

  const transporter = nodemailer.createTransport({
    host: config.host,
    port: Number(config.port) || 587,
    secure: Boolean(config.secure),
    auth: {
      user: config.user,
      pass: config.password || "",
    },
    tls: {
      rejectUnauthorized: false,
    },
  });

  // Verify connection configuration
  await transporter.verify();

  // Send a test email
  const info = await transporter.sendMail({
    from: `"${config.fromName || "Shopify App"}" <${config.fromEmail}>`,
    to: testRecipient,
    subject: `[SMTP Test] Connection Successful for ${config.fromName || "Shopify App"}`,
    text: `Your SMTP configuration is working correctly!\n\nHost: ${config.host}\nPort: ${config.port}\nUser: ${config.user}\nFrom: ${config.fromEmail}\nTimestamp: ${new Date().toISOString()}`,
    html: `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px; border: 1px solid #e2e8f0; border-radius: 8px;">
        <h2 style="color: #15803d; margin-top: 0;">✓ SMTP Connection Successful</h2>
        <p>Your SMTP mail server has been successfully configured and verified.</p>
        <table style="width: 100%; border-collapse: collapse; margin-top: 16px; font-size: 14px;">
          <tr><td style="padding: 6px; font-weight: bold; width: 140px; color: #475569;">SMTP Host:</td><td style="padding: 6px;">${config.host}</td></tr>
          <tr><td style="padding: 6px; font-weight: bold; color: #475569;">Port:</td><td style="padding: 6px;">${config.port} (${config.secure ? "SSL" : "TLS/STARTTLS"})</td></tr>
          <tr><td style="padding: 6px; font-weight: bold; color: #475569;">Username:</td><td style="padding: 6px;">${config.user}</td></tr>
          <tr><td style="padding: 6px; font-weight: bold; color: #475569;">From Address:</td><td style="padding: 6px;">${config.fromName ? `"${config.fromName}" &lt;${config.fromEmail}&gt;` : config.fromEmail}</td></tr>
          <tr><td style="padding: 6px; font-weight: bold; color: #475569;">Verified At:</td><td style="padding: 6px;">${new Date().toLocaleString()}</td></tr>
        </table>
      </div>
    `,
  });

  return info;
}

/**
 * Dispatch Order Email via configured SMTP and record in EmailLog.
 */
export async function sendOrderEmail(shop: string, payload: OrderEmailPayload) {
  const smtpConfig = await getSmtpSetting(shop);

  if (!smtpConfig || !smtpConfig.host || !smtpConfig.user) {
    throw new Error(
      "SMTP server is not configured for this store. Please configure your SMTP settings in the 'SMTP Settings' panel first.",
    );
  }

  const transporter = nodemailer.createTransport({
    host: smtpConfig.host,
    port: smtpConfig.port || 587,
    secure: smtpConfig.secure,
    auth: {
      user: smtpConfig.user,
      pass: smtpConfig.password || "",
    },
    tls: {
      rejectUnauthorized: false,
    },
  });

  const htmlContent = generateOrderEmailHtml(payload, shop);

  const mailOptions = {
    from: `"${smtpConfig.fromName || "Shopify App"}" <${smtpConfig.fromEmail || smtpConfig.user}>`,
    to: payload.recipientEmail,
    cc: payload.ccEmail ? payload.ccEmail.split(",").map((e) => e.trim()).filter(Boolean) : undefined,
    bcc: payload.bccEmail ? payload.bccEmail.split(",").map((e) => e.trim()).filter(Boolean) : undefined,
    subject: payload.subject,
    html: htmlContent,
  };

  try {
    const info = await transporter.sendMail(mailOptions);

    // Save success log
    await prisma.emailLog.create({
      data: {
        shop,
        orderId: payload.orderId,
        orderName: payload.orderName,
        recipient: payload.recipientEmail,
        cc: payload.ccEmail || null,
        bcc: payload.bccEmail || null,
        subject: payload.subject,
        comments: payload.comments || null,
        status: "SENT",
        errorMessage: null,
        itemsSummary: JSON.stringify(
          payload.items.map((i) => ({
            title: i.title,
            qty: i.quantity,
            selectedAttributes: i.selectedAttributes,
          })),
        ),
      },
    });

    return {
      success: true,
      messageId: info.messageId,
      message: `Email successfully sent to ${payload.recipientEmail}!`,
    };
  } catch (err: unknown) {
    const error = err as Error;
    const errorMsg = error.message || "Failed to dispatch email through SMTP";

    // Save failed log
    await prisma.emailLog.create({
      data: {
        shop,
        orderId: payload.orderId,
        orderName: payload.orderName,
        recipient: payload.recipientEmail,
        cc: payload.ccEmail || null,
        bcc: payload.bccEmail || null,
        subject: payload.subject,
        comments: payload.comments || null,
        status: "FAILED",
        errorMessage: errorMsg,
        itemsSummary: JSON.stringify(payload.items),
      },
    });

    throw new Error(errorMsg);
  }
}

/**
 * Retrieve recent email logs for a specific order.
 */
export async function getEmailLogsForOrder(shop: string, orderId: string) {
  return await prisma.emailLog.findMany({
    where: { shop, orderId },
    orderBy: { sentAt: "desc" },
    take: 20,
  });
}
