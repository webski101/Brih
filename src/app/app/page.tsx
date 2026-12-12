import { redirect } from "next/navigation";
import { BrihDesk } from "@/components/brih-desk";
import { currentUser } from "@/lib/auth/session";

export const dynamic = "force-dynamic";

export default async function AppPage() {
  const me = await currentUser();
  if (!me) redirect("/login?next=/app");
  return <BrihDesk email={me.user.email} />;
}
