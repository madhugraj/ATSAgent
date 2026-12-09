/**
 * Microsoft 365 careers mailbox (src/lib/m365-mailbox.server.ts): settings
 * validation and the Graph message → intake mail mapping. Pure — no network,
 * no database writes.
 */
import { describe, expect, test } from "bun:test";

const { m365Settings, toInboundMail } = await import("../src/lib/m365-mailbox.server");

const good = {
  tenant_id: "11111111-2222-3333-4444-555555555555",
  client_id: "abc",
  client_secret: "s3cret",
  mailbox: " Careers@Acme.com ",
};

describe("m365Settings", () => {
  test("accepts a complete connection and normalises the mailbox", () => {
    const s = m365Settings(good);
    expect(s.ok).toBe(true);
    if (s.ok) expect(s.mailbox).toBe("careers@acme.com");
  });

  test("names missing fields", () => {
    const s = m365Settings({ ...good, client_secret: "" });
    expect(s).toEqual({ ok: false, error: "Missing: client_secret." });
  });

  test("refuses a tenant or mailbox that would escape its path segment", () => {
    expect(m365Settings({ ...good, tenant_id: "../evil" }).ok).toBe(false);
    expect(m365Settings({ ...good, mailbox: "a/b@acme.com" }).ok).toBe(false);
    expect(m365Settings({ ...good, mailbox: "not-an-address" }).ok).toBe(false);
  });
});

describe("toInboundMail", () => {
  const msg = {
    id: "AAMk-1",
    subject: "Application: Senior Backend Engineer",
    internetMessageId: "<abc@mail.example>",
    receivedDateTime: "2026-12-09T10:00:00Z",
    hasAttachments: true,
    from: { emailAddress: { name: 'Priya "P" <S>', address: "priya@example.com" } },
    body: { content: "Please find my CV attached." },
  };
  const file = (over: Record<string, unknown> = {}) => ({
    "@odata.type": "#microsoft.graph.fileAttachment",
    name: "Priya_CV.pdf",
    contentType: "application/pdf",
    size: 1000,
    isInline: false,
    contentBytes: "JVBERi0xLjQK",
    ...over,
  });

  test("maps sender, subject, body, id and file attachments", () => {
    const mail = toInboundMail("careers@acme.com", msg, [file()]);
    expect(mail.to).toBe("careers@acme.com");
    expect(mail.from).toBe("Priya P S <priya@example.com>");
    expect(mail.subject).toBe(msg.subject);
    expect(mail.text).toBe("Please find my CV attached.");
    expect(mail.messageId).toBe("<abc@mail.example>");
    expect(mail.attachments).toEqual([
      { filename: "Priya_CV.pdf", content: "JVBERi0xLjQK", contentType: "application/pdf" },
    ]);
  });

  test("drops inline images, item attachments and oversized files", () => {
    const mail = toInboundMail("careers@acme.com", msg, [
      file({ name: "logo.png", isInline: true }),
      file({ "@odata.type": "#microsoft.graph.itemAttachment", name: "fwd.eml" }),
      file({ name: "huge.pdf", size: 20_000_000 }),
      file(),
    ]);
    expect(mail.attachments?.map((a) => a.filename)).toEqual(["Priya_CV.pdf"]);
  });

  test("falls back to the Graph id when there is no internet message id", () => {
    const mail = toInboundMail("careers@acme.com", { ...msg, internetMessageId: null }, []);
    expect(mail.messageId).toBe("m365:AAMk-1");
  });
});
