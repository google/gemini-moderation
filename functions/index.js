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

const { onRequest } = require("firebase-functions/v2/https");
const { VertexAI } = require('@google-cloud/vertexai');
const admin = require('firebase-admin');
const cors = require('cors')({ origin: true });

admin.initializeApp();
const db = admin.firestore();

// Initialize Vertex AI
const vertexAI = new VertexAI({ project: process.env.GCLOUD_PROJECT, location: 'us-central1' });
const model = vertexAI.getGenerativeModel({ model: 'gemini-2.5-flash' });

// Endpoint 1: GET Rules
// Fetches active rules from 'rules' collection and formats them for the extension
exports.getRules = onRequest((req, res) => {
    cors(req, res, async () => {
        try {
            // 1. Query the collection for active rules only
            const snapshot = await db.collection('rules').where('active', '==', true).get();

            const payload = {
                synchronous: [],
                asynchronous: []
            };

            // 2. Sort documents into the correct arrays
            snapshot.forEach(doc => {
                const data = doc.data();
                const rule = {
                    id: doc.id,
                    ...data,
                    // Normalize 'prompt' vs 'value' for the frontend
                    value: data.prompt || data.value
                };

                if (data.category === 'asynchronous' || data.type === 'GenAI') {
                    payload.asynchronous.push(rule);
                } else {
                    payload.synchronous.push(rule);
                }
            });

            res.json(payload);

        } catch (error) {
            console.error("Error fetching rules:", error);
            res.status(500).json({ error: "Internal Server Error" });
        }
    });
});

// Endpoint 2: POST Check Content
exports.checkContent = onRequest((req, res) => {
    cors(req, res, async () => {
        const { text, rules } = req.body;

        if (!text) return res.json({ safe: true });

        let activeRules = rules;

        // Fallback: If client provided no rules, fetch GenAI rules from DB
        if (!activeRules || activeRules.length === 0) {
             activeRules = [];
             const snapshot = await db.collection('rules')
                .where('active', '==', true)
                .where('category', '==', 'asynchronous')
                .get();

             snapshot.forEach(doc => {
                 activeRules.push({ id: doc.id, ...doc.data() });
             });
        }

        const ruleDescriptions = activeRules.map(r => `- ${r.id}: ${r.prompt || r.value}`).join("\n");

        const systemPrompt = `
        You are a content moderation engine.
        Analyze the text against these rules:
        ${ruleDescriptions}

        Return JSON: { "violation": boolean, "violated_rule_id": "ID", "reason": "Short explanation" }
        `;

        try {
            const result = await model.generateContent({
                contents: [{ role: 'user', parts: [{ text: systemPrompt }, { text: `User Text: "${text}"` }] }],
                generationConfig: { responseMimeType: "application/json" }
            });

            const responseText = result.response.candidates[0].content.parts[0].text;
            const json = JSON.parse(responseText);

            if (json.violation) {
                res.json({
                    safe: false,
                    reason: json.reason || "Content Violation",
                    ruleId: json.violated_rule_id
                });
            } else {
                res.json({ safe: true });
            }

        } catch (error) {
            console.error("Vertex AI Error:", error);
            res.status(500).json({ safe: false, reason: "Validation Service Error" });
        }
    });
});

