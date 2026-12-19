import { redirect } from "next/navigation";

export default function RootPage() {
  // The authenticated layout guards access; unauthenticated users are bounced
  // to /login from there.
  redirect("/overview");
}
