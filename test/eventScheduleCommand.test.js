const test = require("node:test");
const assert = require("node:assert/strict");
const command = require("../src/commands/eventSchedule");
const { managerPanelContent } = require("../src/services/eventSchedulerService");

test("registers the guided Harmony scheduler command", () => {
  const json = command.data.toJSON();
  assert.equal(json.name, "harmony-schedule");
  assert.deepEqual(json.options.map((option) => option.name), ["create", "list", "cancel", "update", "review", "setup-calendar", "calendar", "setup-manager", "setup-owner-workspace", "event-titles"]);
  const setupManager = json.options.find((option) => option.name === "setup-manager");
  const setupOwnerWorkspace = json.options.find((option) => option.name === "setup-owner-workspace");
  assert.deepEqual(setupOwnerWorkspace.options.map((option) => option.name), ["channel"]);
  assert.equal(setupOwnerWorkspace.options[0].required, true);
  assert.deepEqual(setupOwnerWorkspace.options[0].channel_types, [0, 5]);
  assert.match(setupOwnerWorkspace.description, /Harmony server/);
  assert.deepEqual(setupManager.options.map((option) => option.name), ["control-channel", "reconciliation-channel"]);
  assert.equal(setupManager.options[0].required, true);
  assert.equal(setupManager.options[1].required, false);

  const create = json.options.find((option) => option.name === "create");
  assert.deepEqual(
    create.options.map((option) => option.name),
    ["title", "calendar", "event-date", "link", "channel", "date", "time", "message", "event-time", "event-timezone", "description", "category", "all-day", "timezone"]
  );
  assert.equal(create.options.find((option) => option.name === "timezone").required, false);
  assert.deepEqual(create.options.find((option) => option.name === "channel").channel_types, [0, 5, 2]);
  const category = create.options.find((option) => option.name === "category");
  assert.ok(category.choices.some((choice) => choice.name === "Shopping / Pop-Up" && choice.value === "shopping"));
  const update = json.options.find((option) => option.name === "update");
  assert.match(update.options.find((option) => option.name === "event-date").description, /YYYY-MM-DD/);
  assert.doesNotMatch(update.options.find((option) => option.name === "event-date").description, /YYYY-MM(?!-DD)/);
  assert.doesNotMatch(setupManager.options[0].description, /Admin-only Harmony control channel/);
  assert.match(managerPanelContent("stray_kids"), /admin controls below/);
  assert.doesNotMatch(managerPanelContent("stray_kids"), /private controls below/);
});
