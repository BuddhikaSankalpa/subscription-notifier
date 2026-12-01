import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { authorized, cookieName } from "@/lib/auth";
import Dashboard from "./dashboard";
export const dynamic = "force-dynamic";
export default async function Page() {
  if (!authorized((await cookies()).get(cookieName)?.value)) redirect("/login");
  return <Dashboard />;
}
