import assert from "node:assert/strict";
import { test } from "node:test";
import { removeLeadFromWorkspace } from "./src/lead-list.ts";
import { canDeleteLead, privateRoleFromAccess } from "./src/permissions.ts";

test("deleting the selected lead updates the list and clears its selection", () => {
  const leads = [{ id: "one" }, { id: "two" }];
  const result = removeLeadFromWorkspace(leads, "one", "one");
  assert.deepEqual(result.leads.map((lead) => lead.id), ["two"]);
  assert.equal(result.selectedId, undefined);
  assert.equal(leads.length, 2);
});

test("deleting another lead keeps the current selection", () => {
  const result = removeLeadFromWorkspace([{ id: "one" }, { id: "two" }], "two", "one");
  assert.deepEqual(result.leads.map((lead) => lead.id), ["two"]);
  assert.equal(result.selectedId, "two");
});

test("delete control is visible only to a private portfolio administrator", () => {
  assert.equal(canDeleteLead("admin", "portfolio_admin"), true);
  assert.equal(canDeleteLead("admin", "lead_operator"), false);
  assert.equal(canDeleteLead("demo", undefined), false);
  assert.equal(canDeleteLead("guest", undefined), false);
  assert.equal(canDeleteLead("admin", undefined), false);
  assert.equal(privateRoleFromAccess("admin", "portfolio_admin"), "portfolio_admin");
  assert.equal(privateRoleFromAccess("admin", "lead_operator"), "lead_operator");
  assert.equal(privateRoleFromAccess("demo", "portfolio_admin"), undefined);
  assert.equal(privateRoleFromAccess("admin", "unexpected"), undefined);
});
