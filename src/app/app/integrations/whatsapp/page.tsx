import type { Metadata } from "next";
import Link from "next/link";
import { CopyLink } from "@/components/app/copy-link";
import { ActionForm, Input, SubmitButton } from "@/components/app/forms";
import { Badge, Card, PageHeader } from "@/components/app/ui";
import { connectionForOrg, graphVersion } from "@/lib/whatsapp";
import { requireWorkspace } from "@/lib/tenancy";
import { appOrigin } from "@/lib/url";
import { ConfirmAction } from "../../finance/_components/confirm-action";
import { connectWhatsAppAction, disconnectWhatsAppAction, regenerateWhatsAppVerifyTokenAction } from "./actions";

export const metadata: Metadata = { title: "WhatsApp" };

export default async function WhatsAppPage() {
  const ws = await requireWorkspace({ manage: true, module: "helpdesk" });
  const conn = await connectionForOrg(ws.org.id);
  const webhookUrl = `${await appOrigin()}/api/inbound/whatsapp`;

  return (
    <>
      <PageHeader
        title="WhatsApp Business"
        description="Receive WhatsApp messages as helpdesk tickets and reply from the ticket. Uses your own WhatsApp Business account through Meta's Cloud API: there is no extra charge from us, Meta bills its own conversation fees."
        actions={
          <Link href="/app/integrations" className="text-sm text-ink-soft hover:text-ink">
            All integrations
          </Link>
        }
      />
      <div className="grid gap-6 lg:grid-cols-2">
        <Card title={conn ? "Connected" : "Connect your number"} actions={conn && <Badge tone="mint">{conn.displayPhone ?? conn.phoneNumberId}</Badge>}>
          {conn && !conn.config && <p className="mb-4 rounded-xl bg-signal/10 px-3 py-2 text-sm text-signal">The saved credentials can no longer be decrypted (the server encryption key changed). Enter them again.</p>}
          <ActionForm action={connectWhatsAppAction} resetOnSuccess={false} className="space-y-3">
            <Input label="Phone number ID" name="phoneNumberId" defaultValue={conn?.phoneNumberId ?? ""} inputMode="numeric" autoComplete="off" required />
            <Input label="Access token (permanent)" name="accessToken" type="password" autoComplete="off" required />
            <Input label="App secret" name="appSecret" type="password" autoComplete="off" required />
            <p className="text-xs text-ink-mute">Checked with Meta, then stored encrypted. The access token sends your replies; the app secret verifies that webhook calls really come from Meta. {conn ? "Saving replaces the current values." : ""}</p>
            <SubmitButton>{conn ? "Replace credentials" : "Connect WhatsApp"}</SubmitButton>
          </ActionForm>
          {conn && (
            <div className="mt-4 border-t border-line pt-4">
              <ConfirmAction action={disconnectWhatsAppAction} fields={{}} confirm="Disconnect WhatsApp? New messages will stop creating tickets." variant="danger">
                Disconnect
              </ConfirmAction>
            </div>
          )}
        </Card>

        <Card title="Set up the webhook in Meta">
          <ol className="list-decimal space-y-3 pl-5 text-sm text-ink-soft">
            <li>
              In <span className="text-ink">developers.facebook.com</span> open your app → WhatsApp → Configuration. Create a permanent token with a System User (permissions <span className="font-mono">whatsapp_business_messaging</span> and <span className="font-mono">whatsapp_business_management</span>) and copy the phone number ID from API Setup.
            </li>
            <li>
              Callback URL:
              <div className="mt-1">
                <CopyLink url={webhookUrl} />
              </div>
            </li>
            <li>
              Verify token:
              {conn?.config ? (
                <div className="mt-1 space-y-2">
                  <CopyLink url={conn.config.verifyToken} />
                  <ConfirmAction action={regenerateWhatsAppVerifyTokenAction} fields={{}} confirm="Generate a new verify token? Update it in Meta too.">
                    Generate a new token
                  </ConfirmAction>
                </div>
              ) : (
                <span className="block text-ink-mute">Connect first: a token is generated for you.</span>
              )}
            </li>
            <li>Click Verify and save, then subscribe to the <span className="font-mono text-ink">messages</span> webhook field.</li>
          </ol>
          <p className="mt-4 text-xs text-ink-mute">
            WhatsApp only allows free-form replies within 24 hours of the customer&apos;s last message; after that, ask them to write again or use an approved template from Meta Business Manager. Graph API {graphVersion()}.
          </p>
        </Card>
      </div>
    </>
  );
}
