const { expect } = require('@playwright/test');
// Every <select> in the app is wrapped by a button and a listbox (browser-ui/select.js); the native element stays in the DOM, hidden,
// holding the value. Give this the locator of the native select to drive it the way a person does.
function dropdown(select) {
  const root = select.locator('xpath=..'), trigger = root.locator('.dd-trigger'), list = root.getByRole('listbox');
  return {
    select, trigger, list,
    option: label => list.getByRole('option', { name: label, exact: true }),
    async pick(label) { await trigger.click(); await list.getByRole('option', { name: label, exact: true }).click(); },
    async pickValue(value) { await trigger.click(); await list.locator(`[data-value="${value}"]`).click(); },
    expectValue: value => expect(select).toHaveValue(value),
  };
}
module.exports = { dropdown };
