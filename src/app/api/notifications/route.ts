import { NextResponse } from "next/server";
import { getNotifications } from "@/lib/store";

export async function GET() {
  return NextResponse.json({ notifications: getNotifications() });
}
