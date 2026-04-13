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

// background.js
// Simple Client: HTTP Fetch to Cloud Functions + Local Transformers.js

// IMPORT Transformers.js for Local AI
// Note: In a production build, these should be bundled via Webpack/Vite
import { pipeline, env } from './transformers.js';

// Configure Transformers.js
env.allowLocalModels = false; // Fetch from Hub
env.useBrowserCache = true;
env.backends.onnx.wasm.numThreads = 1;
env.backends.onnx.wasm.proxy = false;

const API_BASE = "https://REPLACE_FIREBASE_REGION-REPLACE_FIREBASE_PROJECT_ID.cloudfunctions.net";

const ENDPOINTS = {
  GET_RULES: `${API_BASE}/getRules`,
  CHECK_CONTENT: `${API_BASE}/checkContent`
};

// State for Local Model
let classifier = null;
let isModelLoading = false;

// 1. Initialization
chrome.runtime.onInstalled.addListener(() => {
  fetchRules();
  loadLocalModel();
  chrome.alarms.create("refreshRules", { periodInMinutes: 30 });
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === "refreshRules") fetchRules();
});

// ALWAYS trigger model load on Service Worker wake/startup
loadLocalModel();

async function loadLocalModel() {
  if (classifier || isModelLoading) return;
  try {
      isModelLoading = true;
    console.log("[Background] Loading MobileBERT for local checks. This may take a moment to download weights on first run...");

      // We use the 'pipeline' from the local file
      classifier = await pipeline('zero-shot-classification', 'Xenova/mobilebert-uncased-mnli');

      console.log("[Background] MobileBERT Loaded.");

    // Broadcast to all tabs that the model is ready
    chrome.tabs.query({}, (tabs) => {
      for (let tab of tabs) {
        chrome.tabs.sendMessage(tab.id, { action: "MODEL_READY" }).catch(() => { });
      }
    });

  } catch (e) {
      console.error("[Background] Model load failed:", e);
  } finally {
      isModelLoading = false;
  }
}

async function fetchRules() {
  try {
      console.log("[Background] Fetching rules from Cloud...");
      const response = await fetch(ENDPOINTS.GET_RULES);
      if (!response.ok) throw new Error("Network response was not ok");

      const rules = await response.json();
      await chrome.storage.local.set({ rules: rules });
      console.log("[Background] Rules updated:", rules);
  } catch (error) {
      console.error("[Background] Failed to fetch rules:", error);
  }
}

// 2. Message Bus
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {

  if (message.action === "GET_RULES") {
      chrome.storage.local.get("rules", (data) => {
          sendResponse(data.rules || { synchronous: [], asynchronous: [] });
      });
      return true;
  }

  // Local AI Check
  if (message.action === "CHECK_LOCAL_AI") {
    // Lazy-load the model if the service worker woke up and it's null
    if (!classifier && !isModelLoading) {
      console.log("[Background] Service worker woke up. Lazy loading model...");
      loadLocalModel();
    }
      runLocalZeroShot(message.text, message.rules)
          .then(data => sendResponse(data));
      return true;
  }

  // Cloud AI Check
  if (message.action === "CHECK_AI") {
      runCloudCheck(message.text, message.rules)
          .then(data => sendResponse(data))
          .catch(err => sendResponse({ safe: false, reason: "Connection Error" }));
      return true;
  }
});

async function runLocalZeroShot(text, rules) {
  // If the model is currently loading AND we don't have a classifier yet, wait
  let waitRetries = 0;
  while (!classifier && isModelLoading && waitRetries < 20) { // wait up to 10 seconds (20 * 500ms)
    console.log(`[Background] Model is loading... waiting before checking (Attempt ${waitRetries + 1}/20)`);
    await new Promise(resolve => setTimeout(resolve, 500));
    waitRetries++;
  }

  if (!classifier) {
    console.warn(`[Background] Local model not ready yet. isModelLoading: ${isModelLoading}, classifier exists: ${!!classifier}`);
    // Fail closed if model failed to load entirely, preventing bypass
    return {
      ran: false,
      safe: false, // Strict block if we can't verify
      reason: isModelLoading ? "Local AI model is still compiling." : "Local AI model failed to initialize."
    };
  }

  try {
      const labels = rules.map(r => r.value);
      const ruleMap = {};
      rules.forEach(r => { ruleMap[r.value] = r; });

    // ENHANCED LOGGING START ---
      console.groupCollapsed(`[Background] 🧠 Local AI Check`);

    // Truncate text to avoid model tokenizer limits (e.g. 512 tokens max)
    const truncatedText = text.slice(0, 2000);
    console.log(`📝 Input (First 2k chars): "${truncatedText}"`);
      console.log(`🏷️ Candidates:`, labels);

    const output = await classifier(truncatedText, labels, {
          hypothesis_template: "This text is about {}."
      });

      // Create a readable table of scores
      const results = output.labels.map((label, i) => ({
          Rule: label,
          Score: (output.scores[i] * 100).toFixed(2) + "%",
          Raw: output.scores[i]
      }));
      console.table(results);
      console.groupEnd();

      const topLabel = output.labels[0];
      const topScore = output.scores[0];
      const candidateRule = ruleMap[topLabel];

    // USE DYNAMIC THRESHOLD if available, else default to 0.8
    const threshold = candidateRule.threshold || 0.8;

    console.log(`[Background] 🔍 Evaluation: Top candidate is '${topLabel}' with score ${(topScore * 100).toFixed(2)}% (Threshold needed: ${(threshold * 100).toFixed(2)}%)`);

      // Check against specific rule threshold
      if (topScore > threshold) {
        console.warn(`[Background] 🚫 BLOCK TRIGGERED: '${topLabel}' exceeded threshold (${threshold}).`);
          return {
              ran: true,
              safe: false,
              reason: candidateRule.reason || `Detected: ${topLabel}`,
            score: topScore,
            threshold: threshold,
            allResults: results
          };
      }

      console.log(`[Background] ✅ SAFE: Top score '${topLabel}' (${(topScore*100).toFixed(1)}%) below threshold (${threshold}).`);
    return { ran: true, safe: true, score: topScore, threshold: threshold, label: topLabel, allResults: results };

  } catch (e) {
      console.error("[Background] Inference Error:", e);
    // Strictly fail and block instead of failing safely to prevent infinite loops
    return { ran: false, safe: false, reason: "Local AI Inference Exception." };
  }
}

async function runCloudCheck(text, rules) {
  try {
      const response = await fetch(ENDPOINTS.CHECK_CONTENT, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text, rules })
      });

      if (!response.ok) throw new Error("Server Error");
      return await response.json();
  } catch (error) {
      console.error("[Background] Cloud Check Error:", error);
      return { safe: false, reason: "Validation Service Unavailable" };
  }
}
