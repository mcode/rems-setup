import { expect, test, type Page } from "@playwright/test";
import { testUtilKeycloakLogin } from "../util/keycloakLogin";

const display = "SPRAVATO 28 MG NA SPRY";
const ndc = "50458-028-00";
const enrollmentForms = [
  "Patient Enrollment Form",
  "Healthcare Setting Enrollment Form",
  "Pharmacy Enrollment Form",
];
const monitoringForm = "Patient Monitoring Form";
const requestGenerator =
  process.env.REQUEST_GENERATOR_URL || "http://localhost:3000";
const pims = process.env.PIMS_URL || "http://localhost:5050";
const translationEnabled = process.env.NCPDP_FHIR_TRANSLATION === "true";

async function expectPrefill(page: Page, values: string[]) {
  await expect
    .poll(() =>
      page
        .locator("input:visible, textarea:visible")
        .evaluateAll((elements) =>
          elements.map(
            (element) =>
              (element as HTMLInputElement | HTMLTextAreaElement).value
          )
        )
    )
    .toEqual(expect.arrayContaining(values));
}

async function selectChoice(page: Page, label: string | RegExp, value: string) {
  const field = page.getByLabel(label).first();
  await field.clear();
  await field.pressSequentially(value);
  const option = page.getByRole("option", { name: value, exact: true });
  const visibleText = page
    .getByText(value, { exact: true })
    .filter({ visible: true });
  await option.or(visibleText).last().click();
}

test("Spravato enrollment unlocks monitoring and allows pharmacy pickup", async ({
  context,
  page,
  request,
}, testInfo) => {
  test.setTimeout(180_000);
  const pageErrors: string[] = [];
  const consoleDiagnostics: string[] = [];
  const captureErrors = (tab: Page) => {
    tab.on("pageerror", (error) => pageErrors.push(error.message));
    tab.on("console", (message) => {
      if (message.type() === "error") consoleDiagnostics.push(message.text());
    });
  };

  await page.goto(requestGenerator);
  await page.getByRole("button", { name: /Launch/ }).click();
  await testUtilKeycloakLogin({
    page,
    username: process.env.E2E_PRESCRIBER_USERNAME,
    password: process.env.E2E_PRESCRIBER_PASSWORD,
  });
  await expect(page).not.toHaveTitle(/Back Office/);
  const remsAdmin = process.env.REMS_ADMIN_URL || "http://localhost:8090";
  const reset = await request.post(remsAdmin + "/etasu/reset");
  expect(reset.ok()).toBeTruthy();
  const patientSearch = page.getByLabel("Search");
  if (!(await patientSearch.isVisible())) {
    await page.getByRole("button", { name: /^Select a patient$/i }).click();
  }
  await patientSearch.fill("John Snow");
  await page.getByRole("option", { name: "John Snow" }).click();

  const pickOrder = async (medication: string) => {
    await page.getByRole("button", { name: "Request New Medication" }).click();
    await page.getByRole("rowheader", { name: medication }).click();
  };
  const sign = async () => {
    const completed = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().includes("/rems-order-sign")
    );
    await page.getByRole("button", { name: "Sign Order" }).click();
    expect((await completed).ok()).toBeTruthy();
  };
  const formButton = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const open = async (name: string, prefill: string[], screenshot = name) => {
    const popup = page.waitForEvent("popup");
    await formButton(name).click();
    const form = await popup;
    captureErrors(form);
    const login = form.getByLabel("Username or email");
    const loaded = form.getByText(/Form Loaded:/);
    await login.or(loaded).first().waitFor({ timeout: 30_000 });
    if (await login.isVisible()) {
      await testUtilKeycloakLogin({
        page: form,
        username: process.env.E2E_PRESCRIBER_USERNAME,
        password: process.env.E2E_PRESCRIBER_PASSWORD,
      });
    }
    await expect(form).toHaveTitle("REMS SMART on FHIR app");
    await expect(loaded).toBeVisible({ timeout: 30_000 });
    const unfilledOnly = form.locator('input[id^="filterCheckbox"]');
    if (await unfilledOnly.isChecked()) await unfilledOnly.uncheck();
    await expectPrefill(form, prefill);
    await testInfo.attach(screenshot, {
      body: await form.screenshot({ fullPage: true }),
      contentType: "image/png",
    });
    return form;
  };
  const submit = async (form: Page, name: string) => {
    const button = form.getByRole("button", { name: "Submit REMS Bundle" });
    await form.locator('input[id^="filterCheckbox"]').check();
    await form.getByText(/Form Loaded:/).click();
    await expect(button).toBeEnabled();
    const posted = form.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().includes("QuestionnaireResponse/$submit")
    );
    await button.click();
    const response = await posted;
    expect(response.status(), await response.text()).toBe(201);
    console.log(`SMART submitted ${name} (HTTP ${response.status()})`);
    await form.close();
  };

  await pickOrder(display);
  await sign();
  for (const name of enrollmentForms)
    await expect(formButton(name)).toBeVisible();
  await expect(formButton(monitoringForm)).toHaveCount(0);

  const sentRx = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      response.url().endsWith("/ncpdp/script") &&
      response.request().postData()?.includes("<NewRx>")
  );
  await page.getByRole("button", { name: "Send Rx to Pharmacy" }).click();
  const newRx = await sentRx;
  expect(newRx.ok()).toBeTruthy();
  expect(newRx.request().postData()).toContain(`<Code>${ndc}</Code>`);
  expect(await newRx.text()).toMatch(/<Status>\s*<Code>000<\/Code>/);

  const pharmacyPage = await context.newPage();
  const pharmacistPassword = process.env.E2E_PHARMACIST_PASSWORD;
  if (!pharmacistPassword) {
    throw new Error("Set E2E_PHARMACIST_PASSWORD for the PIMS test account");
  }
  const configLoaded = pharmacyPage.waitForResponse(
    (response) =>
      response.request().method() === "GET" &&
      new URL(response.url()).pathname.endsWith("/doctorOrders/api/config")
  );
  await pharmacyPage.goto(pims);
  await pharmacyPage.getByLabel("Username", { exact: true })
    .fill(process.env.E2E_PHARMACIST_USERNAME || "jimpims");
  await pharmacyPage.getByLabel("Password", { exact: true }).fill(pharmacistPassword);
  await pharmacyPage.getByRole("button", { name: "Sign In", exact: true }).click();
  await expect(pharmacyPage.getByRole("tab", { name: "New Orders" })).toBeVisible();
  const pimsConfig = await configLoaded;
  expect(pimsConfig.ok()).toBeTruthy();
  expect(await pimsConfig.json()).toMatchObject({ useIntermediary: true });

  const order = pharmacyPage.locator(".MuiCard-root", { hasText: display })
    .filter({ hasText: "John Snow" })
    .last();
  const verifyPimsOrder = async () => {
    const updated = pharmacyPage.waitForResponse(
      (response) =>
        response.request().method() === "PATCH" &&
        /\/doctorOrders\/api\/updateRx\/[^/]+$/.test(new URL(response.url()).pathname)
    );
    await order.getByRole("button", { name: "Verify Order" }).click();
    const result = await updated;
    expect(result.ok()).toBeTruthy();
    return result.json();
  };

  await expect(order.getByRole("cell", { name: "Pending", exact: true })).toBeVisible();
  const denied = await verifyPimsOrder();
  expect(denied).toMatchObject({
    _id: expect.any(String),
    patientName: "John Snow",
    drugNdcCode: ndc,
    dispenseStatus: "Pending",
    denialReasonCode: "EM",
  });
  expect(denied.authorizationNumber).toBeFalsy();
  if (translationEnabled) expect(denied.caseNumber).toBeFalsy();
  await expect(pharmacyPage.getByRole("alert")).toContainText(/patient.*enroll/i);

  const patient = await open(enrollmentForms[0], [
    "John",
    "Snow",
    "Jane",
    "Doe",
    "Physician",
    "100 Good St",
    "FS0001234",
    "617-555-0170",
    "john.snow@example.test",
  ]);
  await expect
    .poll(() =>
      patient
        .locator("textarea:visible")
        .evaluateAll((fields) =>
          fields.map((field) => (field as HTMLTextAreaElement).value).join(" ")
        )
    )
    .toMatch(/diabetes/i);
  await expect(
    patient.getByRole("button", { name: "Submit REMS Bundle" })
  ).toBeDisabled();
  await patient.getByLabel(/Prescriber Signature/).fill("Jane Doe");
  await patient.getByLabel(/Patient Signature/).fill("John Snow");
  await submit(patient, enrollmentForms[0]);

  await sign();
  await expect(formButton(enrollmentForms[0])).toHaveCount(0);
  await expect(formButton(monitoringForm)).toHaveCount(0);
  const setting = await open(enrollmentForms[1], [
    "Outpatient",
    "Jane",
    "Doe",
    "100 Good St",
    "FS0001234",
  ]);
  await expect(
    setting.getByText("Outpatient Authorized Representative Agreement", {
      exact: true,
    })
  ).toBeVisible();
  await selectChoice(setting, /^Setting Type/, "Inpatient");
  await expect(
    setting.getByText("Outpatient Authorized Representative Agreement", {
      exact: true,
    })
  ).toBeHidden();
  await expect(
    setting.getByText(
      "Healthcare Setting and Pharmacy Authorized Representative",
      { exact: true }
    )
  ).toBeVisible();
  await expectPrefill(setting, ["100 Good St", "FS0001234"]);
  await selectChoice(setting, /^Setting Type/, "Outpatient");
  await selectChoice(
    setting,
    /Outpatient Healthcare Setting Type/,
    "Outpatient Clinic"
  );
  await setting
    .getByLabel(/I acknowledge the agreement/)
    .filter({ visible: true })
    .check();
  await setting
    .getByLabel(/Authorized Representative Signature/)
    .fill("Jane Doe");
  await expect(
    setting.getByText("Additional Healthcare Settings", { exact: true })
  ).toBeHidden();
  await submit(setting, enrollmentForms[1]);

  await sign();
  await expect(formButton(monitoringForm)).toHaveCount(0);
  const pharmacy = await open(enrollmentForms[2], [
    "PIMS Pharmacy A",
    "1837247346",
    "FP0000111",
    "617-555-0111",
    "617-555-0112",
  ]);
  await pharmacy.getByLabel(/Pharmacy NPI \(pilot field/).fill("1234567893");
  await pharmacy
    .getByLabel(/^First Name/)
    .first()
    .fill("Test");
  await pharmacy
    .getByLabel(/^Last Name/)
    .first()
    .fill("Pharmacist");
  await pharmacy.getByLabel(/^Title/).fill("Pharmacist");
  await pharmacy
    .getByLabel(/^Telephone Number/)
    .first()
    .fill("617-555-0111");
  await pharmacy.getByLabel(/^Fax/).first().fill("617-555-0112");
  await pharmacy
    .getByLabel(/^Email Address/)
    .first()
    .fill("pharmacy@example.test");
  await pharmacy.getByLabel(/I acknowledge the agreement/).check();
  await pharmacy
    .getByLabel(/Authorized Representative Signature/)
    .fill("Test Pharmacist");
  await submit(pharmacy, enrollmentForms[2]);

  await sign();
  for (const name of enrollmentForms)
    await expect(formButton(name)).toHaveCount(0);
  await expect(formButton(monitoringForm)).toBeVisible();
  await page.screenshot({
    path: testInfo.outputPath("patient-monitoring-unlocked.png"),
    fullPage: true,
  });
  const monitoring = await open(monitoringForm, [
    "John",
    "Snow",
    "Jane",
    "56 mg",
    "100 Good St",
  ]);
  const enrollment = monitoring.getByLabel(/Is the patient enrolled\?/);
  await expect(enrollment).toBeHidden();
  await selectChoice(
    monitoring,
    /Is this the patient's first treatment/,
    "Yes"
  );
  await expect(enrollment).toBeVisible();
  const durationReason = monitoring.getByText(
    "Reason for Monitoring Less Than Two Hours",
    { exact: true }
  );
  await expect(durationReason).toBeHidden();
  await monitoring.getByLabel(/Total Treatment Duration/).fill("90");
  await expect(durationReason).toBeVisible();
  const eventDetails = monitoring.getByText("Serious Adverse Event Details", {
    exact: true,
  });
  await expect(eventDetails).toBeHidden();
  await selectChoice(
    monitoring,
    /Did the patient experience a serious adverse event/,
    "Yes"
  );
  await expect(eventDetails).toBeVisible();
  await monitoring.close();

  const approved = await verifyPimsOrder();
  expect(approved).toMatchObject({
    _id: denied._id,
    dispenseStatus: "Approved",
    denialReasonCode: null,
    authorizationNumber: expect.stringMatching(/\S/),
    authorizationExpiration: expect.stringMatching(/\S/),
  });
  if (translationEnabled) {
    expect(approved.caseNumber).toBeTruthy();
    expect(approved.authorizationNumber).toMatch(/^RDA-/);
  }
  await pharmacyPage.getByRole("tab", { name: "Verified Orders" }).click();
  await expect(order.getByRole("cell", { name: "Approved", exact: true })).toBeVisible();

  const pickedUp = pharmacyPage.waitForResponse(
    (response) =>
      response.request().method() === "PATCH" &&
      new URL(response.url()).pathname.endsWith(`/updateRx/${denied._id}/pickedUp`)
  );
  await order.getByRole("button", { name: "Mark as Picked Up" }).click();
  const pickup = await pickedUp;
  expect(pickup.ok()).toBeTruthy();
  expect(await pickup.json()).toMatchObject({ _id: denied._id, dispenseStatus: "Picked Up" });
  await pharmacyPage.getByRole("tab", { name: "Picked Up Orders" }).click();
  await expect(order.getByRole("cell", { name: "Picked Up", exact: true })).toBeVisible();

  await page.getByRole("button", { name: /Select a patient John Snow/i }).click();
  await page.getByLabel("Search").fill("John Snow");
  await page.getByRole("option", { name: "John Snow" }).click();
  await pickOrder("Fabhalta 200 MG Oral Capsule");
  await sign();
  await expect(formButton("Prescriber Enrollment Form")).toBeVisible();
  const fabhalta = await open(
    enrollmentForms[2],
    ["1837247346", "617-555-0111", "617-555-0112"],
    "Fabhalta Pharmacy Enrollment"
  );
  await fabhalta.close();
  await testInfo.attach("Browser console diagnostics", {
    body: consoleDiagnostics.join("\n"),
    contentType: "text/plain",
  });
  expect(pageErrors).toEqual([]);
});
