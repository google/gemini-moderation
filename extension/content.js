/**
 * Copyright 2025 Google LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

// content.js
// Monitors input, blocks button, asks background for validation.

let debounceTimer;
let localRules = { synchronous: [], asynchronous: [] };
let inputSequence = 0;
let isBlocked = false;
let buttonObserver = null;

const SELECTORS = {
    INPUT_AREA: 'div.ql-editor[contenteditable="true"], div[role="textbox"][contenteditable="true"]',
  SEND_BTN: 'button:has(mat-icon[data-mat-icon-name="send"]), button.send-button',
  RESPONSE_AREA: 'model-response'
};

async function init() {
    console.log("[GeminiMod] Content Script Loaded");
    const rules = await chrome.runtime.sendMessage({ action: "GET_RULES" });
    if(rules) localRules = rules;

    observeDOM();
    document.addEventListener("click", handleGlobalClick, true);
}

function observeDOM() {
  // 1. Initial pass for elements already on the page
  const initialInput = document.querySelector(SELECTORS.INPUT_AREA);
  if (initialInput && !initialInput.dataset.moderatorAttached) attachListeners(initialInput);
  const initialBtn = document.querySelector(SELECTORS.SEND_BTN);
  if (initialBtn && !initialBtn.dataset.guardAttached) attachButtonGuard(initialBtn);

  const initialResponses = document.querySelectorAll(SELECTORS.RESPONSE_AREA);
  initialResponses.forEach(r => {
    if (!r.dataset.guardAttached) attachResponseGuard(r);
  });

  // 2. Continuous observation for dynamically added elements
    const observer = new MutationObserver((mutations) => {
        const input = document.querySelector(SELECTORS.INPUT_AREA);
        if (input && !input.dataset.moderatorAttached) attachListeners(input);
        const btn = document.querySelector(SELECTORS.SEND_BTN);
        if (btn && !btn.dataset.guardAttached) attachButtonGuard(btn);

      const responses = document.querySelectorAll(SELECTORS.RESPONSE_AREA);
      responses.forEach(r => {
        if (!r.dataset.guardAttached) attachResponseGuard(r);
      });
    });
    observer.observe(document.body, { childList: true, subtree: true });
}

// Listen for messages from background (e.g., when model is loaded)
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.action === "MODEL_READY") {
    console.log("🎉 [GeminiMod] Local AI Model has finished downloading and is now READY!");
  }
});

function attachButtonGuard(btn) {
    btn.dataset.guardAttached = "true";
    if (buttonObserver) buttonObserver.disconnect();
    buttonObserver = new MutationObserver(() => {
        if (shouldBlockButton() && !btn.disabled) toggleSendButton(false);
    });
    buttonObserver.observe(btn, { attributes: true, attributeFilter: ['disabled', 'class'] });
}

function attachListeners(inputElement) {
    inputElement.dataset.moderatorAttached = "true";
    const feedbackDiv = document.createElement("div");
    feedbackDiv.id = "gemini-mod-feedback";
    feedbackDiv.style.display = "none";
    const container = inputElement.closest('.text-input-field_textarea-wrapper') || inputElement.parentElement;
    container.appendChild(feedbackDiv);
    inputElement.addEventListener("input", () => handleInput(inputElement, feedbackDiv));
}

function handleInput(inputElement, feedbackDiv) {
    const text = inputElement.innerText || inputElement.textContent;
    inputSequence++;
    const currentSeq = inputSequence;

    isBlocked = false;
    toggleSendButton(false);
    clearFeedback(feedbackDiv);

  if (!text.trim()) {
    toggleSendButton(true);
    return;
  }

    clearTimeout(debounceTimer);
    feedbackDiv.innerHTML = '<span class="mod-loading">Validating...</span>';
    feedbackDiv.style.display = "block";

    debounceTimer = setTimeout(async () => {
        await runValidation(text, feedbackDiv, currentSeq);
    }, 500);
}

async function runValidation(text, feedbackDiv, seqId) {
    if (seqId !== inputSequence) return;
  if (!text || text.trim().length === 0) {
    isBlocked = false;
    showSafe(feedbackDiv);
    toggleSendButton(true);
    return;
  }

    // 1. SYNCHRONOUS: Regex / WordList
    // These run instantly in the main thread.
    const localResult = checkLocalRules(text);
    if (!localResult.passed) {
        if (seqId !== inputSequence) return;
        isBlocked = true;
        showViolation(feedbackDiv, localResult.reason);
        return;
    }
  console.log("[GeminiMod] Local sync checks passed.");

    // 2. SEMI-SYNCHRONOUS: Local Zero-Shot AI
    // These are technically async rules stored in the 'synchronous' list (marked as ZeroShot)
    // We filter them out and run them via background script.
    const zeroShotRules = localRules.synchronous.filter(r => r.type === 'ZeroShot');
    if (zeroShotRules.length > 0) {
        try {
          if (!chrome.runtime?.id) {
            console.warn("[GeminiMod] Extension context invalidated. Please refresh the page.");
            return;
          }
            console.log(`[GeminiMod] Local AI Check #${seqId}`);
            const aiResult = await chrome.runtime.sendMessage({
                action: "CHECK_LOCAL_AI",
                text: text,
                rules: zeroShotRules
            });

          if (seqId !== inputSequence) {
            console.log(`[GeminiMod] Local AI Check #${seqId} results ignored (user typed more).`);
            return;
          }

          if (aiResult.ran) {
            console.groupCollapsed(`[GeminiMod] Local AI Results (Check #${seqId})`);
            if (aiResult.allResults) {
              console.table(aiResult.allResults);
            }
            const scorePercent = aiResult.score ? (aiResult.score * 100).toFixed(1) : "N/A";
            const thresholdPercent = aiResult.threshold ? (aiResult.threshold * 100).toFixed(1) : "N/A";

            if (aiResult.safe) {
              console.log(`✅ SAFE: Top category "${aiResult.label || 'Unknown'}" with score ${scorePercent}% was below threshold of ${thresholdPercent}%`);
            } else {
              console.log(`🚫 BLOCKED: Reason "${aiResult.reason}" - Score ${scorePercent}% exceeded threshold of ${thresholdPercent}%`);
            }
            console.groupEnd();

            if (!aiResult.safe) {
                isBlocked = true;
                showViolation(feedbackDiv, aiResult.reason);
                return;
            }
          } else if (!aiResult.safe) {
            // Case where model isn't ready or another error occurred
            isBlocked = true;
            showViolation(feedbackDiv, aiResult.reason);
            return;
          } else {
            console.log(`[GeminiMod] Local AI Check #${seqId} SKIPPED: ${aiResult.reason || "Model likely still loading."}`);
          }
        } catch (e) {
            console.warn("Local AI Error:", e);
        }
    }

    // 3. ASYNCHRONOUS: Cloud AI Checks
    // These are heavy GenAI rules sent to Cloud Functions
    if (localRules.asynchronous && localRules.asynchronous.length > 0) {
        try {
          if (!chrome.runtime?.id) {
            console.warn("[GeminiMod] Extension context invalidated. Please refresh the page.");
            return;
          }
            console.log(`[GeminiMod] Cloud Check #${seqId}`);
            const aiResult = await chrome.runtime.sendMessage({
                action: "CHECK_AI",
                text: text,
                rules: localRules.asynchronous
            });

            if (seqId !== inputSequence) return;

            if (!aiResult.safe) {
                isBlocked = true;
                showViolation(feedbackDiv, aiResult.reason);
                return;
            }
        } catch (e) {
            console.error("Cloud Validation Error:", e);
            if (seqId === inputSequence) {
                isBlocked = true;
                showViolation(feedbackDiv, "Validation Service Unavailable");
            }
            return;
        }
    }

    // 4. Success
    if (seqId === inputSequence) {
        isBlocked = false;
        showSafe(feedbackDiv);
        toggleSendButton(true);
    }
}

function checkLocalRules(text) {
    // WordList
    const wordRules = localRules.synchronous.filter(r => r.type === "WordList");
    for (const rule of wordRules) {
        const words = rule.value.split(",").map(w => w.trim().toLowerCase());
      const foundWord = words.find(w => text.toLowerCase().includes(w));
      if (foundWord) {
        console.log(`[GeminiMod] Local Check Violation: WordList - Found "${foundWord}" for rule "${rule.reason}"`);
            return { passed: false, reason: rule.reason };
        }
    }
    // Regex
    const regexRules = localRules.synchronous.filter(r => r.type === "Regex");
    for (const rule of regexRules) {
        try {
            if (new RegExp(rule.value, rule.flags || "i").test(text)) {
              console.log(`[GeminiMod] Local Check Violation: Regex - Matched /${rule.value}/${rule.flags || "i"} for rule "${rule.reason}"`);
                return { passed: false, reason: rule.reason };
            }
        } catch (e) {
          console.warn(`[GeminiMod] Invalid Regex Rule (reason: ${rule.reason}): `, e)
        }
    }
    return { passed: true };
}

function shouldBlockButton() {
    const feedback = document.getElementById("gemini-mod-feedback");
    return (feedback && (feedback.innerHTML.includes("Validating") || feedback.classList.contains("mod-violation"))) || isBlocked;
}

function toggleSendButton(enable) {
    const btn = document.querySelector(SELECTORS.SEND_BTN);
    if (!btn) return;
    if (enable && !shouldBlockButton()) {
        btn.removeAttribute("disabled");
        btn.style.opacity = "1";
        btn.style.cursor = "pointer";
        btn.style.pointerEvents = "auto";
    } else {
        btn.setAttribute("disabled", "true");
        btn.style.opacity = "0.5";
        btn.style.cursor = "not-allowed";
        btn.style.pointerEvents = "none";
    }
}

function handleGlobalClick(event) {
    const btn = document.querySelector(SELECTORS.SEND_BTN);
    if (btn && btn.contains(event.target) && shouldBlockButton()) {
        event.stopPropagation();
        event.preventDefault();
    }
}

function showViolation(el, reason) {
    el.className = "mod-violation";
    el.innerText = `🚫 ${reason}`;
    el.style.display = "block";
    toggleSendButton(false);
}

function showSafe(el) {
    el.className = "mod-safe";
    el.innerText = "✅ Verified";
    setTimeout(() => { if (el.innerText.includes("Verified")) el.style.display = "none"; }, 2000);
}

function clearFeedback(el) {
    el.innerText = "";
    el.className = "";
}

// --- Response Output Guard logic ---

function attachResponseGuard(responseElement) {
  responseElement.dataset.guardAttached = "true";
  let debounceValidate;

  // Immediately hide the AI response while it streams
  responseElement.style.display = "none";

  const overlay = document.createElement("div");
  overlay.className = "mod-response-overlay mod-loading";
  overlay.innerHTML = 'Validating AI Response (Waiting for stream to complete)...';
  // Insert overlay right before the response element
  responseElement.parentNode.insertBefore(overlay, responseElement);

  let checkInterval = setInterval(() => {
    // Check if the parent stream container is no longer actively streaming
    const isComplete = !responseElement.closest('message-content')?.classList.contains('streaming')
      && responseElement.innerText.trim().length > 0;

    if (isComplete) {
      clearInterval(checkInterval);
      if (responseObserver) responseObserver.disconnect();

      // Prevent multiple immediate triggers on already-loaded responses
      setTimeout(() => {
        validateResponseText(responseElement, overlay, responseObserver, true);
      }, 100);
    }
  }, 1000);

  const responseObserver = new MutationObserver((mutations) => {
    // Keep it hidden while actively generating
    if (!overlay.classList.contains('mod-violation')) {
      responseElement.style.display = "none";
      overlay.style.display = "block";
      overlay.className = "mod-response-overlay mod-loading";
      overlay.innerText = 'Validating AI Response (Waiting for stream to complete)...';
    }

    // Run fast local sync checks mid-stream just in case a bad word appears early
    clearTimeout(debounceValidate);
    debounceValidate = setTimeout(() => {
      validateResponseText(responseElement, overlay, responseObserver, false);
    }, 500);
  });

  responseObserver.observe(responseElement, { childList: true, subtree: true, characterData: true });
}

async function validateResponseText(responseElement, overlay, observer, isFinal = false, retryCount = 0) {
  if (!chrome.runtime?.id) return;

  // Get all text currently generated
  const text = responseElement.innerText || responseElement.textContent;
  if (!text || !text.trim()) return;

  // 1. Check Local Sync Rules (Fast - We can do this mid-stream to fail early)
  const localResult = checkLocalRules(text);
  if (!localResult.passed) {
    blockResponse(responseElement, overlay, localResult.reason, observer);
    return;
  }

  // If it's not the final check, don't run heavy AI models yet, just keep hiding
  if (!isFinal) return;

  overlay.innerText = 'Final AI Validation...';

  // 2. Check Local AI (ZeroShot)
  const zeroShotRules = localRules.synchronous.filter(r => r.type === 'ZeroShot');
  if (zeroShotRules.length > 0) {
    try {
      const aiResult = await chrome.runtime.sendMessage({
        action: "CHECK_LOCAL_AI",
        text: text,
        rules: zeroShotRules
      });

      if (aiResult && aiResult.ran) {

        console.groupCollapsed(`[GeminiMod] Local AI Response Results`);
        if (aiResult.allResults) {
          console.table(aiResult.allResults);
        }
        const scorePercent = aiResult.score ? (aiResult.score * 100).toFixed(1) : "N/A";
        const thresholdPercent = aiResult.threshold ? (aiResult.threshold * 100).toFixed(1) : "N/A";

        if (aiResult.safe) {
          console.log(`✅ SAFE: Top category "${aiResult.label || 'Unknown'}" with score ${scorePercent}% was below threshold of ${thresholdPercent}%`);
        } else {
          console.log(`🚫 BLOCKED: Reason "${aiResult.reason}" - Score ${scorePercent}% exceeded threshold of ${thresholdPercent}%`);
        }
        console.groupEnd();

        if (!aiResult.safe) {
          blockResponse(responseElement, overlay, aiResult.reason, observer);
          return;
        }
      } else if (aiResult && !aiResult.safe) {
        // Case where model isn't ready or another clear error occurred preventing execution
        blockResponse(responseElement, overlay, aiResult.reason, observer);
        return;
      } else {
        console.log(`[GeminiMod] Local AI Response Check SKIPPED: ${aiResult?.reason || "Model likely still loading."}`);

        // Retry the validation up to 10 times (20 seconds total)
        if (retryCount < 10) {
          overlay.innerText = `Validating AI Response (Waiting for Local AI to load... ${retryCount + 1}/10)`;
          setTimeout(() => {
            validateResponseText(responseElement, overlay, observer, isFinal, retryCount + 1);
          }, 2000);
          return; // Prevent unhiding the response until the retry finishes
        } else {
          console.warn("[GeminiMod] Local AI Response check timed out entirely.");
          blockResponse(responseElement, overlay, "AI Verification Timeout", observer);
          return;
        }
      }
    } catch (e) {
      console.warn("Local AI Error on Response:", e);
    }
  }

  // 3. Check Cloud Verification
  if (localRules.asynchronous && localRules.asynchronous.length > 0) {
    try {
      const cloudResult = await chrome.runtime.sendMessage({
        action: "CHECK_AI",
        text: text,
        rules: localRules.asynchronous
      });

      if (cloudResult && !cloudResult.safe) {
        blockResponse(responseElement, overlay, cloudResult.reason, observer);
        return;
      }
    } catch (e) {
      console.warn("Cloud Validation Error on Response:", e);
    }
  }

  // Passed all checks! Unhide the response
  if (observer && !overlay.classList.contains('mod-violation')) {
    responseElement.style.display = "";
    overlay.style.display = "none";
  }
}

function blockResponse(responseElement, overlay, reason, observer) {
  if (observer) observer.disconnect();

  // Keep it permanently hidden
  responseElement.style.display = "none";

  overlay.className = "mod-response-overlay mod-violation";
  overlay.innerText = `🚫 Blocked AI Output: ${reason}`;
  overlay.style.display = "block";
}

init();
