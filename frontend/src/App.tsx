import { HomePage } from "./pages/HomePage";
import { AccountPage } from "./pages/AccountPage";

export function App() {
  const path = window.location.pathname.replace(/\/+$/, "") || "/";
  const accountPage = {
    "/login": "login",
    "/signup": "signup",
    "/forgot-password": "forgot",
    "/reset-password": "reset",
    "/profile": "profile",
  }[path] as "login" | "signup" | "forgot" | "reset" | "profile" | undefined;
  if (accountPage) return <AccountPage mode={accountPage} />;
  return <HomePage />;
}
