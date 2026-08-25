import { useState } from "react";
import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useLoaderData, useFetcher, useRouteError } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate } from "../shopify.server";
import {
  getSmtpSetting,
  saveSmtpSetting,
  testSmtpConnection,
} from "../services/email.server";
import type { SmtpConfig } from "../utils/emailTemplate";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const smtpConfig = await getSmtpSetting(session.shop);

  return {
    shop: session.shop,
    smtpConfig: smtpConfig
      ? {
          ...smtpConfig,
          password: smtpConfig.password ? "••••••••" : "",
          hasPassword: !!smtpConfig.password,
        }
      : null,
  };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const formData = await request.formData();
  const intent = formData.get("intent") as string;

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
    const defaultSubject = (formData.get("defaultSubject") as string) || "Order Specification - {order_name}";
    const defaultComments = (formData.get("defaultComments") as string) || "";

    if (!host || !user || !fromEmail) {
      return {
        success: false,
        intent: "save_smtp",
        error: "Host, Username, and From Email are required fields.",
      };
    }

    try {
      await saveSmtpSetting(session.shop, {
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
        success: true,
        intent: "save_smtp",
        message: "SMTP settings successfully saved!",
      };
    } catch (err: unknown) {
      const error = err as Error;
      return {
        success: false,
        intent: "save_smtp",
        error: error.message || "Failed to save SMTP configuration.",
      };
    }
  }

  if (intent === "test_smtp") {
    const host = (formData.get("host") as string) || "";
    const port = Number(formData.get("port")) || 587;
    const secure = formData.get("secure") === "true";
    const user = (formData.get("user") as string) || "";
    let password = (formData.get("password") as string) || "";
    const fromEmail = (formData.get("fromEmail") as string) || "";
    const fromName = (formData.get("fromName") as string) || "";
    const testRecipient = (formData.get("testRecipient") as string) || "";

    if (!testRecipient) {
      return {
        success: false,
        intent: "test_smtp",
        error: "Please enter a test recipient email address.",
      };
    }

    // If password is placeholder, pull actual password from database
    if (password === "••••••••" || !password) {
      const existing = await getSmtpSetting(session.shop);
      if (existing?.password) {
        password = existing.password;
      }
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

    try {
      await testSmtpConnection(config, testRecipient);
      return {
        success: true,
        intent: "test_smtp",
        message: `Test email successfully sent to ${testRecipient}! Your SMTP configuration is valid.`,
      };
    } catch (err: unknown) {
      const error = err as Error;
      return {
        success: false,
        intent: "test_smtp",
        error: `SMTP Test Failed: ${error.message}`,
      };
    }
  }

  return { success: false, intent: "unknown", error: "Invalid action intent" };
};

export default function SmtpSettingsPage() {
  const { shop, smtpConfig } = useLoaderData<typeof loader>();
  const fetcher = useFetcher<typeof action>();

  const [host, setHost] = useState(smtpConfig?.host || "smtp.gmail.com");
  const [port, setPort] = useState(smtpConfig?.port?.toString() || "587");
  const [secure, setSecure] = useState(smtpConfig?.secure || false);
  const [user, setUser] = useState(smtpConfig?.user || "");
  const [password, setPassword] = useState(smtpConfig?.hasPassword ? "••••••••" : "");
  const [showPassword, setShowPassword] = useState(false);
  const [fromEmail, setFromEmail] = useState(smtpConfig?.fromEmail || "");
  const [fromName, setFromName] = useState(smtpConfig?.fromName || "Fashion Orders");
  const [defaultCc, setDefaultCc] = useState(smtpConfig?.defaultCc || "trupti@anbazaar.com");
  const [defaultBcc, setDefaultBcc] = useState(smtpConfig?.defaultBcc || "");
  const [defaultSubject, setDefaultSubject] = useState(
    smtpConfig?.defaultSubject || "Order Specification - {order_name}",
  );
  const [defaultComments, setDefaultComments] = useState(smtpConfig?.defaultComments || "");
  const [testRecipient, setTestRecipient] = useState(smtpConfig?.user || "");

  const isSubmitting = fetcher.state !== "idle";

  // Provider presets helper
  const applyPreset = (preset: "gmail" | "outlook" | "mailgun" | "sendgrid") => {
    if (preset === "gmail") {
      setHost("smtp.gmail.com");
      setPort("587");
      setSecure(false);
    } else if (preset === "outlook") {
      setHost("smtp.office365.com");
      setPort("587");
      setSecure(false);
    } else if (preset === "mailgun") {
      setHost("smtp.mailgun.org");
      setPort("587");
      setSecure(false);
    } else if (preset === "sendgrid") {
      setHost("smtp.sendgrid.net");
      setPort("587");
      setSecure(false);
    }
  };

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    fetcher.submit(
      {
        intent: "save_smtp",
        host,
        port,
        secure: secure.toString(),
        user,
        password,
        fromEmail,
        fromName,
        defaultCc,
        defaultBcc,
        defaultSubject,
        defaultComments,
      },
      { method: "POST" },
    );
  };

  const handleTest = () => {
    if (!testRecipient) {
      alert("Please enter a test recipient email address.");
      return;
    }
    fetcher.submit(
      {
        intent: "test_smtp",
        host,
        port,
        secure: secure.toString(),
        user,
        password,
        fromEmail,
        fromName,
        testRecipient,
      },
      { method: "POST" },
    );
  };

  return (
    <s-page heading="SMTP Mail Server Settings">
      <div style={{ maxWidth: "1000px", margin: "0 auto", display: "flex", flexDirection: "column", gap: "20px" }}>
        
        {/* Status Messages */}
        {fetcher.data?.error && (
          <div
            style={{
              padding: "14px 18px",
              borderRadius: "8px",
              backgroundColor: "#fef2f2",
              border: "1px solid #fecaca",
              color: "#b91c1c",
              fontSize: "14px",
              display: "flex",
              alignItems: "center",
              gap: "10px",
            }}
          >
            <span>⚠️</span>
            <div>
              <strong>Error:</strong> {fetcher.data.error}
            </div>
          </div>
        )}

        {fetcher.data?.message && (
          <div
            style={{
              padding: "14px 18px",
              borderRadius: "8px",
              backgroundColor: "#f0fdf4",
              border: "1px solid #bbf7d0",
              color: "#15803d",
              fontSize: "14px",
              display: "flex",
              alignItems: "center",
              gap: "10px",
            }}
          >
            <span>✓</span>
            <div>
              <strong>Success:</strong> {fetcher.data.message}
            </div>
          </div>
        )}

        {/* Quick Provider Presets */}
        <s-section heading="⚡ Quick Mail Provider Presets">
          <s-paragraph>Select your email service provider for 1-click port and host configuration:</s-paragraph>
          <div style={{ display: "flex", flexWrap: "wrap", gap: "10px", marginTop: "10px" }}>
            <button
              type="button"
              onClick={() => applyPreset("gmail")}
              style={{
                padding: "8px 16px",
                borderRadius: "6px",
                border: "1px solid #cbd5e1",
                backgroundColor: "#ffffff",
                fontSize: "13px",
                fontWeight: 600,
                cursor: "pointer",
              }}
            >
              🔴 Google / Gmail (smtp.gmail.com)
            </button>
            <button
              type="button"
              onClick={() => applyPreset("outlook")}
              style={{
                padding: "8px 16px",
                borderRadius: "6px",
                border: "1px solid #cbd5e1",
                backgroundColor: "#ffffff",
                fontSize: "13px",
                fontWeight: 600,
                cursor: "pointer",
              }}
            >
              🔵 Microsoft / Office 365 (smtp.office365.com)
            </button>
            <button
              type="button"
              onClick={() => applyPreset("mailgun")}
              style={{
                padding: "8px 16px",
                borderRadius: "6px",
                border: "1px solid #cbd5e1",
                backgroundColor: "#ffffff",
                fontSize: "13px",
                fontWeight: 600,
                cursor: "pointer",
              }}
            >
              🟢 Mailgun (smtp.mailgun.org)
            </button>
            <button
              type="button"
              onClick={() => applyPreset("sendgrid")}
              style={{
                padding: "8px 16px",
                borderRadius: "6px",
                border: "1px solid #cbd5e1",
                backgroundColor: "#ffffff",
                fontSize: "13px",
                fontWeight: 600,
                cursor: "pointer",
              }}
            >
              🟣 SendGrid (smtp.sendgrid.net)
            </button>
          </div>
        </s-section>

        {/* Main SMTP Settings Form */}
        <form onSubmit={handleSave}>
          <s-section heading={`SMTP Configuration for ${shop}`}>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "16px" }}>
              
              {/* Host */}
              <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                <label style={{ fontSize: "13px", fontWeight: 600, color: "#334155" }}>
                  SMTP Host Server <span style={{ color: "#dc2626" }}>*</span>
                </label>
                <input
                  type="text"
                  required
                  value={host}
                  onChange={(e) => setHost(e.target.value)}
                  placeholder="e.g. smtp.gmail.com"
                  style={{
                    padding: "10px 12px",
                    borderRadius: "6px",
                    border: "1px solid #cbd5e1",
                    fontSize: "14px",
                  }}
                />
              </div>

              {/* Port & Secure */}
              <div style={{ display: "flex", gap: "12px" }}>
                <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: "6px" }}>
                  <label style={{ fontSize: "13px", fontWeight: 600, color: "#334155" }}>
                    Port <span style={{ color: "#dc2626" }}>*</span>
                  </label>
                  <input
                    type="number"
                    required
                    value={port}
                    onChange={(e) => setPort(e.target.value)}
                    placeholder="587"
                    style={{
                      padding: "10px 12px",
                      borderRadius: "6px",
                      border: "1px solid #cbd5e1",
                      fontSize: "14px",
                    }}
                  />
                </div>
                <div style={{ display: "flex", flexDirection: "column", justifyContent: "flex-end", paddingBottom: "10px" }}>
                  <label style={{ display: "flex", alignItems: "center", gap: "8px", fontSize: "13px", fontWeight: 600, cursor: "pointer" }}>
                    <input
                      type="checkbox"
                      checked={secure}
                      onChange={(e) => setSecure(e.target.checked)}
                      style={{ width: "16px", height: "16px", cursor: "pointer" }}
                    />
                    SSL (Port 465)
                  </label>
                </div>
              </div>

              {/* Username */}
              <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                <label style={{ fontSize: "13px", fontWeight: 600, color: "#334155" }}>
                  SMTP Username / Email <span style={{ color: "#dc2626" }}>*</span>
                </label>
                <input
                  type="text"
                  required
                  value={user}
                  onChange={(e) => setUser(e.target.value)}
                  placeholder="e.g. your-email@gmail.com"
                  style={{
                    padding: "10px 12px",
                    borderRadius: "6px",
                    border: "1px solid #cbd5e1",
                    fontSize: "14px",
                  }}
                />
              </div>

              {/* Password */}
              <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <label style={{ fontSize: "13px", fontWeight: 600, color: "#334155" }}>
                    SMTP Password / App Password <span style={{ color: "#dc2626" }}>*</span>
                  </label>
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    style={{ background: "none", border: "none", color: "#2563eb", fontSize: "12px", cursor: "pointer" }}
                  >
                    {showPassword ? "Hide" : "Show"}
                  </button>
                </div>
                <input
                  type={showPassword ? "text" : "password"}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={smtpConfig?.hasPassword ? "•••••••• (Unchanged)" : "Enter password or App Password"}
                  style={{
                    padding: "10px 12px",
                    borderRadius: "6px",
                    border: "1px solid #cbd5e1",
                    fontSize: "14px",
                  }}
                />
              </div>

              {/* From Name */}
              <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                <label style={{ fontSize: "13px", fontWeight: 600, color: "#334155" }}>
                  Sender Display Name
                </label>
                <input
                  type="text"
                  value={fromName}
                  onChange={(e) => setFromName(e.target.value)}
                  placeholder="e.g. Fashion Store - Production"
                  style={{
                    padding: "10px 12px",
                    borderRadius: "6px",
                    border: "1px solid #cbd5e1",
                    fontSize: "14px",
                  }}
                />
              </div>

              {/* From Email */}
              <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                <label style={{ fontSize: "13px", fontWeight: 600, color: "#334155" }}>
                  Sender From Email <span style={{ color: "#dc2626" }}>*</span>
                </label>
                <input
                  type="email"
                  required
                  value={fromEmail}
                  onChange={(e) => setFromEmail(e.target.value)}
                  placeholder="e.g. orders@fashionstore.com"
                  style={{
                    padding: "10px 12px",
                    borderRadius: "6px",
                    border: "1px solid #cbd5e1",
                    fontSize: "14px",
                  }}
                />
              </div>

              {/* Default CC */}
              <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                <label style={{ fontSize: "13px", fontWeight: 600, color: "#334155" }}>
                  Default CC Email(s)
                </label>
                <input
                  type="text"
                  value={defaultCc}
                  onChange={(e) => setDefaultCc(e.target.value)}
                  placeholder="e.g. trupti@anbazaar.com, team@store.com"
                  style={{
                    padding: "10px 12px",
                    borderRadius: "6px",
                    border: "1px solid #cbd5e1",
                    fontSize: "14px",
                  }}
                />
                <span style={{ fontSize: "11px", color: "#64748b" }}>Separate multiple emails with commas.</span>
              </div>

              {/* Default BCC */}
              <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                <label style={{ fontSize: "13px", fontWeight: 600, color: "#334155" }}>
                  Default BCC Email(s)
                </label>
                <input
                  type="text"
                  value={defaultBcc}
                  onChange={(e) => setDefaultBcc(e.target.value)}
                  placeholder="e.g. archive@store.com"
                  style={{
                    padding: "10px 12px",
                    borderRadius: "6px",
                    border: "1px solid #cbd5e1",
                    fontSize: "14px",
                  }}
                />
              </div>

              {/* Subject Template */}
              <div style={{ gridColumn: "1 / -1", display: "flex", flexDirection: "column", gap: "6px" }}>
                <label style={{ fontSize: "13px", fontWeight: 600, color: "#334155" }}>
                  Default Email Subject Line Template
                </label>
                <input
                  type="text"
                  value={defaultSubject}
                  onChange={(e) => setDefaultSubject(e.target.value)}
                  placeholder="Order Specification - {order_name}"
                  style={{
                    padding: "10px 12px",
                    borderRadius: "6px",
                    border: "1px solid #cbd5e1",
                    fontSize: "14px",
                  }}
                />
                <span style={{ fontSize: "11px", color: "#64748b" }}>
                  Use <code>&#123;order_name&#125;</code> as placeholder for the order number (e.g. #021839).
                </span>
              </div>

              {/* Default Comments */}
              <div style={{ gridColumn: "1 / -1", display: "flex", flexDirection: "column", gap: "6px" }}>
                <label style={{ fontSize: "13px", fontWeight: 600, color: "#334155" }}>
                  Default Instructions / Comments for Manufacturer
                </label>
                <textarea
                  rows={3}
                  value={defaultComments}
                  onChange={(e) => setDefaultComments(e.target.value)}
                  placeholder="e.g. Please expedite stitching according to attached measurements."
                  style={{
                    padding: "10px 12px",
                    borderRadius: "6px",
                    border: "1px solid #cbd5e1",
                    fontSize: "14px",
                    fontFamily: "inherit",
                  }}
                />
              </div>

            </div>

            <div style={{ marginTop: "20px", display: "flex", justifyContent: "flex-end" }}>
              <button
                type="submit"
                disabled={isSubmitting}
                style={{
                  backgroundColor: "#008060",
                  color: "#ffffff",
                  padding: "10px 24px",
                  borderRadius: "6px",
                  border: "none",
                  fontWeight: 600,
                  fontSize: "14px",
                  cursor: isSubmitting ? "not-allowed" : "pointer",
                }}
              >
                {isSubmitting ? "Saving..." : "💾 Save SMTP Settings"}
              </button>
            </div>
          </s-section>
        </form>

        {/* Live Test Connection Card */}
        <s-section heading="🧪 Test SMTP Connection & Send Test Email">
          <s-paragraph>
            Dispatch a real verification email to confirm that your SMTP credentials, TLS handshake, and port settings are working correctly:
          </s-paragraph>
          <div style={{ display: "flex", gap: "12px", marginTop: "12px", alignItems: "center" }}>
            <input
              type="email"
              value={testRecipient}
              onChange={(e) => setTestRecipient(e.target.value)}
              placeholder="Enter recipient email for test message"
              style={{
                flex: 1,
                padding: "10px 12px",
                borderRadius: "6px",
                border: "1px solid #cbd5e1",
                fontSize: "14px",
              }}
            />
            <button
              type="button"
              onClick={handleTest}
              disabled={isSubmitting}
              style={{
                backgroundColor: "#2563eb",
                color: "#ffffff",
                padding: "10px 20px",
                borderRadius: "6px",
                border: "none",
                fontWeight: 600,
                fontSize: "14px",
                cursor: isSubmitting ? "not-allowed" : "pointer",
                whiteSpace: "nowrap",
              }}
            >
              {isSubmitting ? "Testing Handshake..." : "🚀 Send Test Email"}
            </button>
          </div>
        </s-section>

      </div>
    </s-page>
  );
}

export function ErrorBoundary() {
  return boundary.error(useRouteError());
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
