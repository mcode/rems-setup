import type { Locator, Page } from "@playwright/test";
/**

# Test Plan: Demo Workflow

User: The test is acting as the Prescriber role.


 */

import { expect, test } from "@playwright/test";
import { testUtilKeycloakLogin } from "../util/keycloakLogin";

/* Ideally these would be sourced from the testing environment, but constants are fine too. */
const patientName = "John Snow";
const patientMiddleInitial = "J";
const medication = "Turalio";

// test.slow();

test("UC1: content appears in SMART on FHIR, fill out patient enroll form", async ({ context, page }) => {
  test.setTimeout(180_000);
  // 1. Go to the EHR UI at <http://localhost:3000>
  await page.goto("localhost:3000");
  await page.waitForLoadState("networkidle");

  // 1a. Sign in 
  await page.getByRole('button', { name: /Launch/ }).click();
  const credentials = {
    username: process.env.E2E_PRESCRIBER_USERNAME,
    password: process.env.E2E_PRESCRIBER_PASSWORD,
  };
  await testUtilKeycloakLogin({ page, ...credentials });

  const finishLaunch = async (target: Page, ready: Locator) => {
    const login = target.getByLabel("Username or email");
    await login.or(ready).first().waitFor({ timeout: 30_000 });
    if (await login.isVisible()) {
      await testUtilKeycloakLogin({ page: target, ...credentials });
    }
    await expect(ready).toBeVisible({ timeout: 30_000 });
  };

  const signOrder = async () => {
    const response = page.waitForResponse(
      res => res.request().method() === "POST" && res.url().includes("/rems-order-sign")
    );
    await page.getByRole("button", { name: "Sign Order", exact: true }).click();
    expect((await response).ok()).toBeTruthy();
  };

  const openOrderForm = async (name: string) => {
    const popup = page.waitForEvent("popup");
    await page.getByRole("button", { name, exact: true }).click();
    const form = await popup;
    await finishLaunch(form, form.getByRole("button", { name: "Submit REMS Bundle" }));
    return form;
  };

  const submitForm = async (form: Page, name: string) => {
    const submit = form.getByRole("button", { name: "Submit REMS Bundle" });
    await form.getByText("Form Loaded:").click();
    await expect(submit).toBeEnabled();
    const posted = form.waitForResponse(
      response => response.request().method() === "POST" && response.url().includes("QuestionnaireResponse/$submit")
    );
    await submit.click();
    const response = await posted;
    expect(response.status(), await response.text()).toBe(201);
    console.log(`SMART submitted ${name} (HTTP ${response.status()})`);
  };

  // 1c1. Expect blank state.
  await expect(page).toHaveTitle(/EHR/);
  await expect(page.getByText("Select A Patient")).toBeVisible();
  await expect(page.getByRole("button", { name: "Send RX to PIMS" })).not.toBeVisible();

  // 1b. Clear any lingering state in the database.
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'Reset PIMS Database' }).click();
  await page.getByRole('button', { name: 'Clear EHR In-Progress Forms' }).click();
  await page.getByRole('button', { name: 'Reset REMS-Admin Database' }).click();
  await page.getByRole('button', { name: 'Clear EHR Dispense Statuses', exact: true }).click();
  await page.getByRole('button', { name: 'Reconnect EHR' }).click();
  await finishLaunch(page, page.getByRole('button', { name: /^Select a patient$/i }));


  // 2. Click **Patient Select** button in upper left.
  const searchField = page.getByLabel('Search');
  if (!(await searchField.isVisible())) {
    await page.getByRole('button', { name: /^Select a patient$/i }).click();
  }
  await searchField.fill(patientName);
  await page.getByRole('option', { name: patientName }).click();

  // 3. Find **John Snow** in the list of patients and click the first dropdown menu next to his name.
  await expect(page.getByText("ID").first()).toBeVisible();
  await page.getByRole('button', { name: 'Request New Medication' }).click();


  // 4. Select **2183126 (MedicationRequest) Turalio 200 MG Oral Capsule** in the dropdown menu.
  await page.getByRole('rowheader', { name: 'Turalio 200 MG Oral Capsule' }).click();


  // 5c. Expect the search dialog to have closed.
  await expect(page.getByText("Bobby Tables")).not.toBeVisible();

  // 5c2. Check that patient got selected
  await expect(page.getByText(`Name: ${patientName}`)).toBeVisible();

  // 5c3. Check that medication got selected
  const medicationRE = new RegExp(`MedicationRequest.*${medication}`, "i");
  await expect(page.getByText(medicationRE)).toBeVisible();

  // 6. Click **Send Rx to PIMS** at the bottom of the page to send a prescription to the Pharmacist.
  await page.getByRole('button', { name: 'Send Rx to Pharmacy' }).click();

  // TODO: Expect feedback! but GUI doesn't show any yet.

  // 7. Click **Submit to REMS-Admin** at the bottom of the page, which demonstrates the case where an EHR has CDS Hooks
  //    implemented natively.
  await signOrder();

  // 8. After several seconds you should receive a response in the form of two **CDS cards**:
  // ??? what is the right timeout here?
  // TODO: Can we make this slightly more specific in a way that's meaningful / visible to the user?
  //       e.g. `page.getByRole("warning", { name: "No Cards" })...`
  await expect(page.getByText("No Cards")).not.toBeVisible({ timeout: 5000 });

  // TODO: These are fragile selectors--fix the GUI to be more testable / user friendly (e.g. by adding title to a card)
  const patientRequirementsCard = page.locator(".MuiCardContent-root", {
    hasText: `${medication} REMS Patient Requirements`,
  });

  const prescriberRequirementsCard = page.locator(".MuiCardContent-root", {
    hasText: `${medication} REMS Prescriber Requirements`,
  });

  await expect(patientRequirementsCard).toBeInViewport();
  await expect(prescriberRequirementsCard).toBeVisible();

  const smartPage = await openOrderForm("Patient Enrollment Form");
  await expect(smartPage).toHaveTitle("REMS SMART on FHIR app");

  const providerSignature = smartPage.getByRole('row', { name: 'Signature * Name (Printed) * Date * Show date picker NPI *' }).getByLabel('Signature *');
  await providerSignature.fill('Jane Doe');

  const patientSignature = smartPage.getByRole('row', { name: 'Signature * Name (Printed) * Date * Show date picker', exact: true }).getByLabel('Signature *');
  await patientSignature.fill('John Doe');

  // John Snow's fixture omits the required patient middle initial.
  await smartPage.getByLabel(/^Middle Initial:/).fill(patientMiddleInitial);
  await smartPage.getByLabel('Check box in this section if there is no hepatic medical history').check();
  await submitForm(smartPage, "Turalio Patient Enrollment");
  await smartPage.close();

  /*
    - 12a. Alternatively fill out only some of the questionnaire for an asynchronous workflow and hit **Save to EHR**.
    - 12b. Visit the Patient Portal at <http://localhost:3000/patient-portal> and lay the role of the patient.
    - 12c. Login to the Patient Portal, use **JohnSnow** for the username and **john** for the password.
    - 12d. Select the saved Questionnaire and fill out the rest of the questionnaire as well as the patient signature in
      the questionnaire and hit **Save to EHR** again.
    - 12e. Go back to the EHR UI at <http://localhost:3000> and select the latest saved questionnaire from the second
      dropdown next to John Snow's name and continue in the role of the prescriber.
    - 12f. Click **Relaunch DTR** and fill out the remainder of the questionnaire, including the prescriber signature,
      then click **Submit REMS Bundle**. */

  /* 13. A new UI will appear with REMS Admin Status and Medication Status. */ 
  // Bug: this page does not show etasu status anymore
  // await expect(smartPage.getByRole("heading", { name: "REMS Admin Status" })).toBeVisible();
  // await expect(smartPage.getByRole("heading", { name: "Medication Status" })).toBeVisible();

  // // hit rems admin status button here to see etasu status
  // await smartPage.getByRole("button", { name: /view etasu/i }).click();
  // await expect(smartPage.getByText("Prescriber").first()).toBeVisible();

  // PIMS has a separate login, and it keeps the session in the current tab.
  const pharmacyPage = await context.newPage();
  await pharmacyPage.goto("http://localhost:5050/");
  const pharmacistPassword = process.env.E2E_PHARMACIST_PASSWORD;
  if (!pharmacistPassword) throw new Error("Set E2E_PHARMACIST_PASSWORD for the PIMS test account");
  await pharmacyPage.getByLabel("Username", { exact: true }).fill(process.env.E2E_PHARMACIST_USERNAME || "jimpims");
  await pharmacyPage.getByLabel("Password", { exact: true }).fill(pharmacistPassword);
  await pharmacyPage.getByRole("button", { name: "Sign In", exact: true }).click();
  await expect(pharmacyPage.getByRole("tab", { name: "New Orders" })).toBeVisible();

  /* 16. See the Doctor Order that was sent to the pharmacist from the prescriber and use the **Verify ETASU** button to get
    a status update of the REMS requirements submitted */

  /* 16c1: Verify we are looking at New Orders */
  // TODO: can't figure out this step.
  // await expect(pharmacyPage.getByRole("button", { name: "New Orders" })).toHaveClass("MuiTab-textColorPrimary");

  /* Find the specific medication's card. */
  // TODO: Update code to make more testable and user-friendly
  const pharmacyMedCard = pharmacyPage.locator(".MuiPaper-root", { hasText: medication }).first();

  /* 16c2: Verify we are looking at New Orders */
  await expect(pharmacyMedCard).toBeVisible();

  /* 16c3: Verify medication order is Pending status. */
  /* TODO: This is a 'lazy' selector; Pending could match somewhere else. But the code as written doesn't
   * label the table columns, so the alternative is something fragile to changes in the order of cells. */
  await expect(pharmacyMedCard.getByText("Pending")).toBeVisible();

  /* 17. Go Back to the EHR UI at <http://localhost:3000> and play the role of the prescriber again, select patient John Snow
    from the patient select UI.*/

  // Back to CRD App on :3000
  await page.goto("http://localhost:3000/");
  await page.waitForLoadState("networkidle");
  await page.getByRole('button', { name: 'Launch', exact: true }).click();
  await finishLaunch(page, page.getByRole('button', { name: /^Select a patient$/i }));
  const searchField2 = page.getByLabel('Search');
  if (!(await searchField2.isVisible())) {
    await page.getByRole('button', { name: /^Select a patient$/i }).click();
  }
  await searchField2.fill(patientName);
  await page.getByRole('option', { name: patientName }).click();

  // Find **John Snow** in the list of patients and click the first dropdown menu next to his name.
  await expect(page.getByText("ID").first()).toBeVisible();
  await page.getByRole('button', { name: 'Request New Medication' }).click();


  // Select **2183126 (MedicationRequest) Turalio 200 MG Oral Capsule** in the dropdown menu.
  await page.getByRole('rowheader', { name: 'Turalio 200 MG Oral Capsule' }).click();


  //. Expect the search dialog to have closed.
  await expect(page.getByText("Bobby Tables")).not.toBeVisible();

  // . Check that patient got selected
  await expect(page.getByText(`Name: ${patientName}`)).toBeVisible();

  //  Check that medication got selected
  const medicationRE2 = new RegExp(`MedicationRequest.*${medication}`, "i");
  await expect(page.getByText(medicationRE)).toBeVisible();


  const smartOnFHIRPagePromise2 = page.waitForEvent("popup");
  await page.getByRole("button", { name: "Launch SMART on FHIR App" }).click();
  const page3 = await smartOnFHIRPagePromise2;
  await finishLaunch(page3, page3.getByLabel("Select Medication Request"));

  /* 18. From the medications dropdown select **Turalio 200 MG Oral Capsule**, which should populate the screen with cards
    similar to those seen in step 7. */

  await page3.getByLabel("Select Medication Request").click();

  await page3.getByRole('option', { name: 'Turalio 200 MG Oral Capsule' }).click();
  /* 19aw. Wait for the network accesses to complete, otherwise we'll hit the popup before the status loads. */
  await page3.waitForLoadState("networkidle");

  /* 19a. Use the **Check ETASU** button to get status updates on the REMS request */
  await page3.getByRole("button", { name: /ETASU:/i }).click();

  await page3.waitForLoadState("networkidle");
  // TODO: fragile use of class selector
  const remsPopup = page3.locator(".MuiBox-root", { hasText: "REMS Status" });

  await expect(remsPopup.getByText("Patient Enrollment")).toBeVisible();

  /* 19.c1. Number of checks and x's should sum to four...not sure if I like this 'check'.
   * But it also demonstrates how to do custom error strings and computation-based testing.
   */
  const checksCount = remsPopup.getByTestId("CheckCircleIcon").count();
  const closeCount = remsPopup.getByTestId("CloseIcon").count();
  expect(
    (await checksCount) + (await closeCount),
    `REMS Status panel showed wrong number of total icons (${checksCount} checks, ${closeCount} closes)`
  ).toEqual(4);

  /** Dismiss the modal */
  await remsPopup.press("Escape");

  await expect(remsPopup).not.toBeVisible();

  /* 19b. Use the **Check Pharmacy** buttons to get status updates on the prescription  */

  await page3.getByRole("button", { name: /MEDICATION:/i }).click();
  await page3.waitForLoadState("networkidle");

  // TODO: fragile use of class selector
  const pharmacyPopup = page3.locator(".MuiBox-root", { hasText: "Medication Status" });

  await expect(pharmacyPopup.getByRole("heading", { name: "Medication Status" })).toBeVisible();
  // await expect(pharmacyPopup.getByText("Status: Not Started")).toBeVisible();

  /** Dismiss the modal */
  await pharmacyPopup.press("Escape");

  await expect(pharmacyPopup).not.toBeVisible();

  // Turalio returns its enrollment links on order-sign. Standalone SMART uses order-select.
  await signOrder();
  const assessment = await openOrderForm("Prescriber Knowledge Assessment Form");
  await submitForm(assessment, "Turalio Prescriber Knowledge Assessment");
  await assessment.close();

  await signOrder();
  const prescriberEnrollment = await openOrderForm("Prescriber Enrollment Form");
  await prescriberEnrollment.getByLabel('Signature *').fill('Jane Doe');
  await submitForm(prescriberEnrollment, "Turalio Prescriber Enrollment");
  await prescriberEnrollment.close();

  /* 21. Once all the REMS ETASU are met, go back to <http://localhost:5050> and play the role of the Pharmacist, using the
    **Verify Order** button to move the prescription over to the **Verified Orders** Tab. Click on the **Verified
    Orders** Tab and from there use the **Mark as Picked Up** button to move the prescription over to the **Picked Up
    Orders** Tab. */

    const pharmacyPage2 = pharmacyPage;
    await pharmacyPage2.bringToFront();
    const pharmacyMedCard2 = pharmacyPage2.locator(".MuiPaper-root", { hasText: medication }).first();
  
    /* 21d: Verify we are looking at New Orders */
    await expect(pharmacyMedCard2).toBeVisible();
    await expect(pharmacyMedCard2.getByText("Pending")).toBeVisible();

    /* 21e: View etasu, ensure its been met and hit verify order */
    await pharmacyPage2.getByRole('button', { name: 'VIEW ETASU' }).click();
    await expect(pharmacyPage2.getByText('✅').first()).toBeVisible();
    const numChecks = await pharmacyPage2.getByText('✅').count();
    expect(
      (numChecks),
      `REMS Status panel showed wrong number of green check icons (${numChecks} checks)`
    ).toEqual(4);
    
    await pharmacyPage2.getByRole('button', { name: 'Close' }).click();

    await pharmacyPage2.getByRole('button', { name: 'VERIFY ORDER' }).click();

    await expect(pharmacyMedCard2).not.toBeVisible();

    /* 21f: Go to verify order tab */
    await pharmacyPage2.getByRole('tab', { name: 'Verified Orders' }).click();
    await expect(pharmacyMedCard2).toBeVisible();

    await expect(pharmacyMedCard2.getByText("Approved")).toBeVisible();
    await pharmacyPage2.getByRole('button', { name: 'Mark as Picked Up' }).click();
    await expect(pharmacyMedCard2).not.toBeVisible();


    /* 21g: Go to mark as pickedup */
    await pharmacyPage2.getByRole('tab', { name: 'Picked Up Orders' }).click();
    await expect(pharmacyMedCard2).toBeVisible();

    await expect(pharmacyMedCard2.getByText("Picked Up")).toBeVisible();
  
  /* 22. Go back to the SMART on FHIR App launched in step 17 and play the role of the prescriber using the **Check
    Pharmacy** button to see the status change of the prescription. */
    // Check Medication Status in the standalone SMART app.
    await page3.getByRole("button", { name: /MEDICATION:/i }).click();
    await page3.waitForLoadState("networkidle");

    const popup = page3.locator(".MuiBox-root", { hasText: "Medication Status" });

    await expect(popup.getByRole("heading", { name: "Medication Status" })).toBeVisible();
    // await expect(popup.getByText("Status: Picked Up")).toBeVisible();

    /** Dismiss the modal */
    await popup.press("Escape");

    // Re-sign to get the monitoring form after dispensing approval.
    await signOrder();
    const statusForm = await openOrderForm("Patient Status Update Form");
    await statusForm.getByLabel(/^Middle Initial:/).fill(patientMiddleInitial);
    await statusForm.getByLabel('Signature *').fill('Jane Doe');
    await submitForm(statusForm, "Turalio Patient Status Update");
    await statusForm.close();

    // hit rems admin status button here to see etasu status
    await page3.getByRole("button", { name: /ETASU:/i }).click();
    await page3.waitForLoadState("networkidle");
    await expect(remsPopup.getByRole('list')).toContainText('Patient Status Update');

});
