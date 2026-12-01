import { channelSettings, helpdeskOrgBySlug } from "@/lib/helpdesk-inbound";
import { ChatWidget } from "./widget";

export default async function ChatPage({ params }: PageProps<"/chat/[slug]">) {
  const { slug } = await params;
  const org = await helpdeskOrgBySlug(slug);
  const settings = org ? await channelSettings(org.id) : null;
  if (!org || !settings?.chatEnabled) {
    return <div className="grid min-h-dvh place-items-center bg-card p-6 text-center text-sm text-ink-soft">Chat is not available right now.</div>;
  }
  return <ChatWidget slug={org.slug} orgName={org.name} greeting={settings.chatGreeting || `Hi! How can we help you at ${org.name}?`} />;
}
