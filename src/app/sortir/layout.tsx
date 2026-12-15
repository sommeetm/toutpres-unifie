import type { ReactNode } from "react";
import AppHeader from "@/components/layout/AppHeader";
import BottomNav from "@/components/layout/BottomNav";

export default function SortirLayout({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col bg-sable pb-20 text-ink">
      <AppHeader searchPlaceholder="Rechercher un événement, une commune..." />
      <main className="flex-1">{children}</main>
      <BottomNav active="agenda" />
    </div>
  );
}
