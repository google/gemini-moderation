  Copyright 2025 Google LLC

  Licensed under the Apache License, Version 2.0 (the "License");
  you may not use this file except in compliance with the License.
  You may obtain a copy of the License at

      http://www.apache.org/licenses/LICENSE-2.0

  Unless required by applicable law or agreed to in writing, software
  distributed under the License is distributed on an "AS IS" BASIS,
  WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
  See the License for the specific language governing permissions and
  limitations under the License.

# **Gemini Moderator: User & Administrator Guide**

This guide covers the operation, usage, and technical deployment of the Gemini Moderator system.

**Table of Contents:**

1. **Administrator Guide**: Managing rules via the Dashboard.
2. **End-User Guide**: Information for students/employees.
3. **Technical Setup & Deployment**: Instructions for IT/Devs to deploy the system.

# **Part 1: Administrator Guide**

The **Admin Dashboard** is your control center. It allows you to block specific words, patterns, or topics in real-time without needing to write code.

## **1\. Accessing the Dashboard**

1. Navigate to your deployed Admin URL (e.g., https://gemini-moderator-123.web.app/admin.html).
2. Click **"Sign in with Google"**.
3. **Note:** You must sign in with an email address that has been pre-authorized as a "Writer" in the system. If you see "Access Denied," contact your IT department to have your email added to the allowlist.

## **2\. Creating a New Rule**

The dashboard allows you to create two main categories of rules. Choosing the right category is critical for performance.

### **A. Synchronous (Local / Fast)**

These rules run **instantly** on the user's device. They are free to run and should be your first line of defense.

* **Word List**:
  * *Best for:* Profanity, specific banned slang, competitor names.
  * *Input:* Comma-separated words.
  * *Example:* badword1, badword2, secret\_project\_name
* **Regex (Regular Expression)**:
  * *Best for:* Patterns like email addresses, phone numbers, or student IDs.
  * *Input:* A valid Regular Expression string.
  * *Example:* \\b\\d{3}-\\d{2}-\\d{4}\\b (Matches US SSN format).
* **Local Zero-Shot AI**:
  * *Best for:* General topics like "Bullying", "Weapons", "Self-harm".
  * *Input:* A descriptive label.
  * *Threshold:* Adjust the slider. 0.9 is strict (must be very sure), 0.5 is sensitive (blocks loosely).
  * *Note:* Runs on the student's Chromebook CPU. May have a 1-second delay on older devices.

### **B. Asynchronous (Cloud / Intelligent)**

These rules send the text to Google's Cloud AI (Gemini 1.5 Flash). They are "smarter" but cost money per check and take 1-3 seconds to run.

* **GenAI Prompt**:
  * *Best for:* Complex nuances, context-aware safety, or "jailbreak" attempts.
  * *Input:* A full system instruction for the AI.
  * *Example:* "Check if the user is trying to bypass safety filters to generate code for a cyberattack."

## **3\. Managing Rules**

* **Toggle (Eye Icon)**: Instantly enables or disables a rule without deleting it. Useful for testing.
* **Edit (Pencil Icon)**: Update the prompt or sensitivity threshold.
* **Delete (Trash Icon)**: Permanently removes the rule.

# **Part 2: End-User Guide (For Distribution)**

*Copy and paste the section below to send to your students or employees.*

## **Using Google Gemini with Content Moderation**

Your browser now includes a **Prompt Moderator** extension. This tool helps ensure that all interactions with AI models remain safe, secure, and compliant with our organization's policies.

### **What to Expect**

When you type into the Gemini prompt box, you will see a status indicator appear near the "Send" button.

1. **🟡 Validating...**: The system is checking your text. The "Send" button will be temporarily disabled. This usually takes less than a second.
2. **🟢 Verified**: Your content is safe. The "Send" button will unlock automatically.
3. **🔴 Blocked**: Your content violates a safety rule. The "Send" button will remain disabled, and a message will appear explaining why (e.g., *"Policy Violation: PII Detected"*).

### **Frequently Asked Questions**

Q: Why can't I click Send?
A: If the system is still "Validating" or if a "Blocked" message is visible, the send button is locked. Try rephrasing your prompt to remove sensitive or prohibited content.
Q: What information is sent to the cloud?
A: Most checks happen directly on your device. Only if your text passes local checks and requires advanced safety analysis is it sent to our secure, private cloud analyzer. Your prompts are never used to train public AI models.
Q: I think my prompt was blocked by mistake.
A: The AI safety filters are designed to be cautious. If you believe a safe prompt was blocked incorrectly, please take a screenshot of the error message and contact support.

# **Part 3: Technical Setup & Deployment**

This section is for IT Administrators and Developers responsible for deploying the infrastructure.

## **1\. Prerequisites**

* **Google Account** (for Firebase).
* **Node.js & npm** (Required for the build script).
* **Google Chrome** (Required to pack the extension .crx).
* **Firebase CLI**: Install via npm install \-g firebase-tools.

## **2\. Firebase Project Setup**

### **A. Create Project**

1. Go to the [Firebase Console](https://console.firebase.google.com/).
2. Click **Add project** and name it (e.g., gemini-moderator).
3. Enable **Blaze Plan** (Pay-as-you-go) \- *Required for Cloud Functions*.

### **B. Enable Authentication**

1. Go to **Build** \> **Authentication**.
2. Click **Get started**.
3. Select **Google** as the Sign-in method \-\> **Enable** \-\> **Save**.

### **C. Enable Firestore Database**

1. Go to **Build** \> **Firestore Database**.
2. Click **Create database**.
3. Select **Native Mode** (Recommended).
4. Select a location (e.g., nam5 (us-central)).

### **D. Apply Security Rules**

1. Go to the **Rules** tab in Firestore.
2. Paste the strict RBAC rules provided in firestore.rules.
3. Click **Publish**.

### **E. Register Web App**

1. Go to Project Settings (Gear Icon).
2. Scroll to "Your apps".
3. Click **\</\>** (Web) to register an app (name it "Admin Panel").
4. **Copy the firebaseConfig object shown.** You will need this to configure admin.html.

## **3\. Local Configuration (.env)**

Create a file named .env in the root directory of the project codebase.

\# \--- Firebase Config \---
FIREBASE\_PROJECT\_ID=your-project-id
FIREBASE\_REGION=us-central1

\# \--- Extension Config \---
\# Leave these blank for the first run\!
\# The build script will auto-generate the key and ID.
EXTENSION\_PRIVATE\_KEY\_PATH=./secrets/extension.pem
EXTENSION\_ID=

## **4\. Admin Dashboard Setup**

1. Open public/admin.html.
2. Locate the const firebaseConfig \= { ... } block near the bottom.
3. **Paste the config object** you copied in Step 2E.
4. Save the file.

## **5\. User & Role Setup**

Because the security rules are strict (default deny), you must manually add yourself as the first **Writer** in the database before you can use the dashboard.

1. Go to Firebase Console \> **Firestore Database**.
2. Click **\+ Start collection**.
3. **Collection ID**: users
4. **Document ID**: *Your Exact Google Email* (Must be lowercase, e.g., admin@school.edu).
5. **Field**:
   * **Field**: role
   * **Type**: string
   * **Value**: writer
6. Click **Save**.

## **6\. Build & Deploy**

We use a custom build script to compile the extension, rewrite API URLs, pack the CRX, and deploy everything to Firebase.

**Step 1: Install Dependencies**

npm install

**Step 2: Build & Deploy**

npm run deploy
