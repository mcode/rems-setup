import { Page, expect } from "@playwright/test";

// Local demo defaults are alice / alice. CI supplies a prescriber login.
const USERNAME = "alice";
const PASSWORD = "alice";

/** Attempts to log into a fresh Keycloak page using a hard-coded username/password, or the one specified in the call. */
export async function testUtilKeycloakLogin(props: { page: Page; username?: string; password?: string }) {
  const { page, username = USERNAME, password = PASSWORD } = props;
  
  await page.waitForLoadState("networkidle");
  await page.getByLabel("Username or email").fill(username);
  await page.getByLabel("Password", { exact: true }).fill(password);
  const submitButton = page.getByRole("button", { name: "Sign In" });
  await submitButton.click();
  await expect(submitButton).not.toBeVisible();
}
