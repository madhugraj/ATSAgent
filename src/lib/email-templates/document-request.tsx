import * as React from "react";

import type { TemplateEntry } from "./registry";
import { EmailLayout, layoutStyles } from "./email-layout";

interface Props {
  candidateName?: string;
  orgName?: string;
  jobTitle?: string;
  /** Plain list of documents, one per line. */
  documents?: string;
  replyTo?: string;
  dueDate?: string;
  /** Why an earlier copy was not accepted. */
  note?: string;
}

const { text } = layoutStyles;

const Email = ({
  candidateName,
  orgName = "the hiring team",
  jobTitle = "your new role",
  documents,
  replyTo,
  dueDate,
  note,
}: Props) => (
  <EmailLayout
    preview={`Your offer for ${jobTitle} is approved — documents next`}
    orgName={orgName}
    heading="Your offer is approved"
    greeting={candidateName ? `Hi ${candidateName},` : "Hello,"}
  >
    <p style={text}>
      Good news: your offer for <strong>{jobTitle}</strong> with <strong>{orgName}</strong> has been
      approved. Before we send you the formal offer letter, we need to verify a few documents.
      Please send us:
    </p>
    {note ? (
      <p style={text}>
        <strong>About the copy you sent earlier:</strong> {note}
      </p>
    ) : null}
    {documents ? (
      <ul>
        {documents.split("\n").map((d) => (
          <li key={d} style={text}>
            {d}
          </li>
        ))}
      </ul>
    ) : null}
    <p style={text}>
      {replyTo ? (
        <>
          Reply to this email or send them to <strong>{replyTo}</strong>
        </>
      ) : (
        "Reply to this email with the documents attached"
      )}
      {dueDate ? ` by ${dueDate}` : ""}. Clear scans or photos are fine.
    </p>
    <p style={text}>
      Please reply from this email address and name each file after the document (for example
      &ldquo;PAN.pdf&rdquo;), so we can match them to your application. Your offer letter follows
      once they are checked.
    </p>
  </EmailLayout>
);

export const template = {
  component: Email,
  subject: (data: Props) =>
    `Your offer is approved — documents for your offer letter (${data["jobTitle"] ?? "your new role"})`,
  displayName: "Pre-onboarding document request",
  previewData: {
    candidateName: "Sana",
    orgName: "Yavar TechWorks",
    jobTitle: "Platform SRE",
    documents: "Photo identity (PAN or passport)\nLatest three payslips\nRelieving letter",
    replyTo: "careers@yavar.example",
    dueDate: "Friday, 16 October",
  },
} satisfies TemplateEntry;
