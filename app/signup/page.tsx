import { redirect } from "next/navigation";
import Header from "../components/Header";
import Footer from "../components/Footer";
import { getCurrentCustomer } from "../../lib/storefront/session";
import { safeNextPath } from "../../lib/storefront/auth";
import SignupForm from "./SignupForm";
import GoogleSignInButton from "../components/auth/GoogleSignInButton";
import "../styles/account.css";

export const dynamic = "force-dynamic";
// Private page: keep it out of search results.
export const metadata = { title: "Create account", robots: { index: false, follow: true } };

export default async function SignupPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string }>;
}) {
  const { next } = await searchParams;
  const safeNext = next ? safeNextPath(next) : undefined;
  if (await getCurrentCustomer()) redirect(safeNext ?? "/account");

  return (
    <>
      <Header />
      <main className="auth-wrap">
        <h1>Create your account</h1>
        <p className="auth-sub">Track orders and check out faster</p>
        <GoogleSignInButton next={safeNext} label="Sign up with Google" />
        <SignupForm next={safeNext} />
      </main>
      <Footer />
    </>
  );
}
