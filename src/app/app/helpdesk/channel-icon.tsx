import { Globe, LifeBuoy, Mail, MessageCircle, MessagesSquare, Phone } from "lucide-react";
import type { TICKET_CHANNELS } from "@/db/schema";
import { cn } from "@/lib/utils";

type Channel = (typeof TICKET_CHANNELS)[number];

export const CHANNEL_LABEL: Record<Channel, string> = {
  email: "Email",
  whatsapp: "WhatsApp",
  chat: "Live chat",
  portal: "Portal",
  web: "Web form",
  phone: "Phone",
};

const ICONS = { email: Mail, whatsapp: MessageCircle, chat: MessagesSquare, portal: LifeBuoy, web: Globe, phone: Phone } as const;

/** Small channel glyph with an accessible label. */
export function ChannelIcon({ channel, className }: { channel: Channel; className?: string }) {
  const Icon = ICONS[channel];
  return <Icon aria-label={CHANNEL_LABEL[channel]} role="img" className={cn("size-4 shrink-0 text-ink-soft", className)} />;
}
