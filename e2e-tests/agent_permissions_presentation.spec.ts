import { expect } from "@playwright/test";
import { test } from "./helpers/test_helper";

test("settings shows friendly agent permissions with expandable technical details", async ({
  po,
}) => {
  await po.navigation.goToSettingsTab();

  await expect(
    po.page.getByText(
      "Always allow is a global preference for future requests, not just this request or app. Separate safety checks may still apply.",
    ),
  ).toBeVisible();
  await expect(po.page.getByText("Install packages", { exact: true })).toBeVisible();

  const dependencyRow = po.page
    .getByText("Install packages", { exact: true })
    .locator("xpath=../../..");
  const detailsButton = dependencyRow.getByRole("button", {
    name: "Technical details",
  });
  await expect(detailsButton).toHaveAttribute("aria-expanded", "false");
  await detailsButton.click();
  await expect(detailsButton).toHaveAttribute("aria-expanded", "true");
  await expect(dependencyRow.getByText("add_dependency", { exact: true })).toBeVisible();
  await expect(
    po.page.getByText(
      "Install or refresh npm packages. A bare package preserves an existing version constraint; use package@latest to explicitly upgrade it.",
    ),
  ).toBeVisible();
  await expect(
    po.page.getByRole("combobox", { name: "Permission for Install packages" }),
  ).toBeVisible();
});
