import type { Template } from "@/lib/templates";
import { PlayCircle, SlidersHorizontal, Eye } from "lucide-react";

export default function TemplateSetup({ template: t }: { template: Template }) {
    const local = t.id === "ticket-router";
    const Icon = t.previewOnly ? Eye : local ? PlayCircle : SlidersHorizontal;
    const label = t.previewOnly ? "Preview only" : local ? "Local sample" : "Setup required";
    return (
        <div className="mt-3 flex w-full items-start gap-2 border-t border-border/70 pt-3 text-[13px] leading-5">
            <Icon aria-hidden className={"mt-0.5 h-4 w-4 shrink-0 " + (t.previewOnly ? "text-muted-foreground" : local ? "text-emerald-700 dark:text-emerald-300" : "text-amber-800 dark:text-amber-300")} />
            <div>
                <span className="block font-semibold">{label}</span>
                <span className="text-muted-foreground">{t.setup ?? "No external actions or scheduled runs."}</span>
            </div>
        </div>
    );
}
