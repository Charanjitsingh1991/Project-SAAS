import { plain } from "@/lib/biometric-http";

/** Devices report command results here; we send no commands, so just acknowledge. */
export async function POST() {
  return plain("OK");
}

export async function GET() {
  return plain("OK");
}
