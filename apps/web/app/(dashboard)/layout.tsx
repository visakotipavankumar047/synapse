import { Suspense } from "react";
import { DashboardShell } from "@/components/dashboard/shell";

export default function Layout({ children }: { children: React.ReactNode }) {
  return <Suspense fallback={null}><DashboardShell>{children}</DashboardShell></Suspense>;
}
