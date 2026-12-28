import { Suspense } from "react";
import { Sessions } from "@/components/dashboard/sessions";
import { PageTitle } from "@/components/dashboard/shared";

export default function Page() {
  return <Suspense fallback={<PageTitle title="Sessions" description="Loading session records…" />}><Sessions /></Suspense>;
}
