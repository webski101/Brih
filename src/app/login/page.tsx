import { AuthPage } from "@/components/auth/auth-page";

export const metadata = { title: "Log in · Brih" };

export default function LoginPage(props: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  return <AuthPage mode="login" searchParams={props.searchParams} />;
}
