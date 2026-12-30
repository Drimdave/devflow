// A missing acknowledgement can mean the write committed but its reply was lost.
// Never retry the insert or the user's workflow on that basis.
export const HISTORY_WARNING = "Could not confirm this run was saved to Runs. Check the destination before retrying.";
export type HistoryReceipt =
    | { historySaved: true; runId: string }
    | { historySaved: false; historyWarning: string }
    | { historySaved: null }; // Unsaved canvas or no webhook trigger.

export async function recordHistory(
    eligible: boolean,
    save: () => Promise<string | undefined>,
    owns?: () => Promise<boolean>,
): Promise<HistoryReceipt> {
    if (!eligible) return { historySaved: null };
    try {
        if (!owns || await owns()) {
            const runId = await save();
            if (runId) return { historySaved: true, runId };
        }
    } catch {
        // Keep database diagnostics out of responses and logs.
    }
    return { historySaved: false, historyWarning: HISTORY_WARNING };
}
