/*!
 * DataRole AI - form safeguards (drop-in), v3
 *
 * What it does, before your existing submit code runs:
 *   1. Shows a short notice (data and analytics roles only, remove sensitive details).
 *   2. Adds a required consent checkbox that links to the Privacy Policy and Terms.
 *   3. Adds a hidden trap field that real people never fill in.
 *   4. Blocks the submit when the resume, job description or email looks wrong,
 *      or when the resume contains an Aadhaar or PAN number.
 *   5. Makes the same browser wait between reports (cooldown).
 *
 * It does NOT replace your existing submit code. If a check fails it stops the
 * submit and shows a message. If everything passes, your code runs as before.
 *
 * Install: save as /form-safeguards.js in your project, then add this line
 * just before </body> in your page:
 *     <script src="/form-safeguards.js" defer></script>
 *
 * Assumptions (change CONFIG if your page differs):
 *   - The form (or a wrapper around it) has id="audit-form".
 *   - The first textarea is the resume, the second textarea is the job description.
 *   - There is one email input and one submit button.
 *
 * Changes in v2:
 *   - Checks no longer run twice when a button click leads to a form submit.
 *   - The submit button selector no longer picks the wrong button.
 *   - A console warning appears if the form or fields are not found.
 *   - The trap field has a name that browsers do not autofill.
 *   - The consent checkbox has a name and a timestamp field, so the values
 *     are sent if your code posts the form fields.
 *   - Aadhaar and PAN numbers in the resume are blocked.
 *   - window.drSafeguards.clearCooldown() lets your code reset the wait
 *     when the report request fails.
 *
 * Changes in v3:
 *   - After the checks pass, the form is sent in the background (no page change),
 *     so visitors no longer land on the plain "Accepted" page. They see a thank-you
 *     message on the same page instead.
 *
 * Important: these checks run in the visitor's browser. They stop honest mistakes
 * and simple bots. A script that posts straight to your Make.com webhook skips
 * them, so repeat the same checks inside Make.com.
 */
(function () {
  "use strict";

  var CONFIG = {
    formId: "audit-form",
    minResumeChars: 200,
    maxResumeChars: 15000,
    minJdChars: 80,
    maxJdChars: 8000,
    cooldownSeconds: 120,
    privacyUrl: "/privacy.html",
    termsUrl: "/terms.html",
    storageKey: "dr_last_submit",
    trapName: "dr_hp_field",
    successText: "Thank you! Your report is being prepared and will arrive at your email in a few minutes. If you do not see it, check your Spam or Promotions folder and mark it as Not spam.",
    failText: "Sorry, we could not send your request. Check your internet connection and try again."
  };

  function ready(fn) {
    if (document.readyState !== "loading") { fn(); }
    else { document.addEventListener("DOMContentLoaded", fn); }
  }

  function make(tag, attrs, html) {
    var node = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (key) { node.setAttribute(key, attrs[key]); });
    if (html) { node.innerHTML = html; }
    return node;
  }

  function readStore(key) {
    try { return Number(window.localStorage.getItem(key) || 0); } catch (e) { return 0; }
  }

  function writeStore(key, value) {
    try { window.localStorage.setItem(key, String(value)); } catch (e) { /* storage blocked: skip cooldown */ }
  }

  function removeStore(key) {
    try { window.localStorage.removeItem(key); } catch (e) { /* storage blocked: nothing to clear */ }
  }

  ready(function () {
    var root = document.getElementById(CONFIG.formId);
    if (!root) {
      console.warn("form-safeguards: no element with id '" + CONFIG.formId + "' found. Safeguards are off.");
      return;
    }
    var form = root.tagName === "FORM" ? root : root.querySelector("form");
    var scope = form || root;

    var areas = scope.querySelectorAll("textarea");
    var resumeEl = areas[0];
    var jdEl = areas[1];
    var emailEl = scope.querySelector('input[type="email"]') ||
                  scope.querySelector('input[name*="mail" i], input[id*="mail" i]');
    var submitBtn = scope.querySelector('button[type="submit"], input[type="submit"], button:not([type])') ||
                    scope.querySelector("button");

    if (!resumeEl || !jdEl || !emailEl || !submitBtn) {
      console.warn("form-safeguards: could not find two textareas, an email input and a button. Safeguards are off.");
      return;
    }

    /* ---------- styles (neutral, inherit the page's fonts and colours) ---------- */
    var style = make("style", {}, [
      ".dr-safe-notice{margin:12px 0;padding:10px 12px;border-left:3px solid currentColor;font-size:.9em;line-height:1.5;opacity:.85}",
      ".dr-safe-consent{display:flex;gap:8px;align-items:flex-start;margin:12px 0;font-size:.9em;line-height:1.5;cursor:pointer}",
      ".dr-safe-consent input{margin-top:3px;flex:none}",
      ".dr-safe-trap{position:absolute!important;left:-10000px!important;width:1px;height:1px;overflow:hidden}",
      ".dr-safe-msg{margin:10px 0;font-size:.92em;line-height:1.5;color:#b3261e;min-height:0}",
      ".dr-safe-msg:empty{display:none}",
      ".dr-safe-msg.dr-ok{color:#166534;background:#dcfce7;padding:10px 12px;border-radius:6px}"
    ].join(""));
    document.head.appendChild(style);

    /* ---------- injected elements ---------- */
    var notice = make("div", { "class": "dr-safe-notice" },
      "Right now this tool supports data and analytics roles only. " +
      "Before you paste, remove Aadhaar or PAN numbers, date of birth and home address from your resume text.");

    var consentLabel = make("label", { "class": "dr-safe-consent" },
      '<input type="checkbox" id="dr-consent" name="consent" value="yes">' +
      '<span>I agree to the <a href="' + CONFIG.privacyUrl + '" target="_blank" rel="noopener">Privacy Policy</a> and ' +
      '<a href="' + CONFIG.termsUrl + '" target="_blank" rel="noopener">Terms</a>. ' +
      "My text is processed by Google Gemini and Make.com and stored in a private Google Sheet for up to 90 days.</span>");
    var consentEl = consentLabel.querySelector("input");

    var consentTimeEl = make("input", { type: "hidden", name: "consent_at", value: "" });

    var trap = make("div", { "class": "dr-safe-trap", "aria-hidden": "true" },
      '<label>Leave this field empty <input type="text" name="' + CONFIG.trapName + '" tabindex="-1" autocomplete="off"></label>');
    var trapEl = trap.querySelector("input");

    var message = make("div", { "class": "dr-safe-msg", role: "alert", "aria-live": "polite" });

    var anchor = (submitBtn.closest && submitBtn.closest(".form-footer")) || submitBtn;
    anchor.parentNode.insertBefore(notice, anchor);
    anchor.parentNode.insertBefore(consentLabel, anchor);
    anchor.parentNode.insertBefore(consentTimeEl, anchor);
    anchor.parentNode.insertBefore(trap, anchor);
    anchor.parentNode.insertBefore(message, anchor);

    /* ---------- checks ---------- */
    function showError(text) {
      message.className = "dr-safe-msg";
      message.textContent = text;
      if (typeof message.scrollIntoView === "function") {
        message.scrollIntoView({ block: "center", behavior: "smooth" });
      }
    }

    function showSuccess(text) {
      message.className = "dr-safe-msg dr-ok";
      message.textContent = text;
      if (typeof message.scrollIntoView === "function") {
        message.scrollIntoView({ block: "center", behavior: "smooth" });
      }
    }

    function check() {
      if (trapEl.value) { return { silent: true }; }

      var resume = (resumeEl.value || "").trim();
      var jd = (jdEl.value || "").trim();
      var email = (emailEl.value || "").trim();

      if (resume.length < CONFIG.minResumeChars) {
        return { error: "Your resume text looks too short. Paste the full text (at least " + CONFIG.minResumeChars + " characters)." };
      }
      if (resume.length > CONFIG.maxResumeChars) {
        return { error: "Your resume text is too long. Keep it under " + CONFIG.maxResumeChars + " characters." };
      }
      if (/\b\d{4}[ -]?\d{4}[ -]?\d{4}\b/.test(resume) || /\b[A-Z]{5}\d{4}[A-Z]\b/i.test(resume)) {
        return { error: "Remove Aadhaar or PAN numbers from your resume text before you continue." };
      }
      if (jd.length < CONFIG.minJdChars) {
        return { error: "The job description looks too short. Paste the full text (at least " + CONFIG.minJdChars + " characters)." };
      }
      if (jd.length > CONFIG.maxJdChars) {
        return { error: "The job description is too long. Keep it under " + CONFIG.maxJdChars + " characters." };
      }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
        return { error: "Enter a valid email address. Your report is sent there." };
      }
      if (!consentEl.checked) {
        return { error: "Tick the box to accept the Privacy Policy and Terms." };
      }
      var waitMs = readStore(CONFIG.storageKey) + CONFIG.cooldownSeconds * 1000 - Date.now();
      if (waitMs > 0) {
        return { error: "Please wait " + Math.ceil(waitMs / 1000) + " seconds before running another audit." };
      }
      return { ok: true };
    }

    /* Sends the form in the background so the visitor stays on the page. */
    function sendInBackground() {
      var url = form.getAttribute("action");
      if (!url || !window.fetch || !window.FormData) { return false; }
      var data = new FormData(form);
      submitBtn.disabled = true;
      window.fetch(url, { method: "POST", body: data, mode: "no-cors" }).then(function () {
        showSuccess(CONFIG.successText);
        submitBtn.disabled = false;
      }).catch(function () {
        removeStore(CONFIG.storageKey);
        submitBtn.disabled = false;
        showError(CONFIG.failText);
      });
      return true;
    }

    /* Returns true when the submit may continue, false when it was stopped. */
    function guard(event) {
      var result = check();
      if (result.ok) {
        message.textContent = "";
        consentTimeEl.value = new Date().toISOString();
        writeStore(CONFIG.storageKey, Date.now());
        return true;
      }
      event.preventDefault();
      event.stopImmediatePropagation();
      if (result.error) { showError(result.error); }
      return false;
    }

    /* Lets your own code reset the wait, for example when the report request fails:
       window.drSafeguards.clearCooldown(); */
    window.drSafeguards = {
      clearCooldown: function () { removeStore(CONFIG.storageKey); }
    };

    /* ---------- wiring: run before any other handler ---------- */
    var clickPassedAt = 0;

    if (form) {
      document.addEventListener("submit", function (event) {
        if (event.target !== form) { return; }
        /* A click that already passed the checks must not be checked again. */
        if (Date.now() - clickPassedAt < 3000) { return; }
        if (guard(event)) {
          /* Checks passed: send in the background instead of leaving the page. */
          if (sendInBackground()) {
            event.preventDefault();
            event.stopImmediatePropagation();
          }
        }
      }, true);
    }

    var isSubmitType = !!form && (submitBtn.type === "submit");
    if (!isSubmitType) {
      document.addEventListener("click", function (event) {
        if (!submitBtn.contains(event.target)) { return; }
        if (guard(event)) { clickPassedAt = Date.now(); }
      }, true);
    }
  });
})();
