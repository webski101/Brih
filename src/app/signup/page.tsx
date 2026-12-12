import { AuthPage } from "@/components/auth/auth-page";

export const metadata = { title: "Sign up · Brih" };

export default function SignupPage(props: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  return <AuthPage mode="signup" searchParams={props.searchParams} />;
}
