import type { Lead } from "./types";

export function removeLeadFromWorkspace(leads: Lead[], selectedId: string | undefined, deletedId: string) {
  return {
    leads: leads.filter((lead) => lead.id !== deletedId),
    selectedId: selectedId === deletedId ? undefined : selectedId,
  };
}
