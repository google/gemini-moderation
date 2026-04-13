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

const fs = require('fs-extra');
const path = require('path');
const { execSync } = require('child_process');
const archiver = require('archiver');
const crypto = require('crypto');
require('dotenv').config();

// --- CONFIGURATION ---
const CONFIG = {
    srcDir: './extension',
    distDir: './dist',
    publicDir: './public',
    manifestFile: 'manifest.json',
    crxName: 'gemini-moderator.crx',
    // Default location to save key if not specified in .env
    defaultKeyPath: './secrets/extension.pem',
    rewriteFiles: [
        'background.js',
        'manifest.json'
    ],
    replacements: {
        'FIREBASE_PROJECT_ID': 'REPLACE_FIREBASE_PROJECT_ID',
        'FIREBASE_REGION': 'REPLACE_FIREBASE_REGION'
    }
};

async function build() {
    console.log('🚀 Starting Build Process...');

    // 1. Increment Version
    const newVersion = await incrementVersion();

    // 2. Clean & Prepare
    console.log('🧹 Cleaning dist folder...');
    await fs.remove(CONFIG.distDir);
    await fs.ensureDir(CONFIG.distDir);
    await fs.ensureDir(CONFIG.publicDir);
    // Ensure secrets dir exists for the key
    await fs.ensureDir(path.dirname(CONFIG.defaultKeyPath));

    // 3. Copy Extension Files
    console.log('qm Copying extension files...');
    await fs.copy(CONFIG.srcDir, CONFIG.distDir);

    // 4. Perform Rewrites
    console.log('✏️  Rewriting environment variables...');
    for (const file of CONFIG.rewriteFiles) {
        const filePath = path.join(CONFIG.distDir, file);
        if (await fs.pathExists(filePath)) {
            let content = await fs.readFile(filePath, 'utf8');

            for (const [envKey, placeholder] of Object.entries(CONFIG.replacements)) {
                const value = process.env[envKey];
                if (value) {
                    const regex = new RegExp(placeholder, 'g');
                    content = content.replace(regex, value);
                    console.log(`   > Replaced ${placeholder} in ${file}`);
                } else {
                    console.warn(`   ! Warning: No .env value found for ${envKey}`);
                }
            }
            await fs.writeFile(filePath, content);
        }
    }

    // 5. Create ZIP (Web Store)
    console.log('📦 Creating extension.zip...');
    await zipDirectory(CONFIG.distDir, path.join('./', 'extension.zip'));

    // 6. Smart Packing (CRX + PEM Handling)
    console.log('🔐 Handling CRX Packing & ID Generation...');
    await handleCrxPacking();

    // 7. Generate Update Manifest (Always run this last)
    await generateUpdateManifest(newVersion);

    console.log('✅ Build Complete!');
}

// --- STEPS ---

async function incrementVersion() {
    const manifestPath = path.join(CONFIG.srcDir, 'manifest.json');
    try {
        const manifest = await fs.readJson(manifestPath);
        const parts = manifest.version.split('.').map(Number);
        // Increment patch version (1.0.0 -> 1.0.1)
        parts[2] = (parts[2] || 0) + 1;
        const newVersion = parts.join('.');

        manifest.version = newVersion;
        await fs.writeJson(manifestPath, manifest, { spaces: 2 });

        console.log(`⬆️  Bumped version to: ${newVersion}`);
        return newVersion;
    } catch (e) {
        console.error('   ! Failed to increment version:', e.message);
        return '1.0.0'; // Fallback
    }
}

async function handleCrxPacking() {
    // 1. Determine where the key SHOULD be
    let keyPathStr = process.env.EXTENSION_PRIVATE_KEY_PATH || CONFIG.defaultKeyPath;
    let keyPath = path.resolve(keyPathStr);

    const distAbs = path.resolve(CONFIG.distDir);
    const generatedCrx = path.resolve('./dist.crx');
    const generatedPem = path.resolve('./dist.pem');

    let cmd = `google-chrome --pack-extension="${distAbs}"`;
    let isKeyExisting = await fs.pathExists(keyPath);

    if (isKeyExisting) {
        console.log(`   > Found existing key at: ${keyPath}`);
        cmd += ` --pack-extension-key="${keyPath}"`;
    } else {
        console.log('   > No private key found. Chrome will generate a new one.');
    }

    try {
        // Run Chrome Packing
        execSync(cmd, { stdio: 'inherit' });

        // 2. Move CRX to Public
        const targetCrx = path.join(CONFIG.publicDir, CONFIG.crxName);
        if (await fs.pathExists(generatedCrx)) {
            await fs.move(generatedCrx, targetCrx, { overwrite: true });
            console.log(`   > Moved CRX to ${targetCrx}`);
        } else {
            console.error('   ! Critical: CRX was not generated. Check Chrome output above.');
        }

        // 3. Handle New Key Generation
        const envUpdates = {};

        // If we didn't have a key before, but Chrome made one (dist.pem)
        if (!isKeyExisting && await fs.pathExists(generatedPem)) {
            console.log(`   > New Key Generated! Moving to ${keyPath}`);
            await fs.move(generatedPem, keyPath, { overwrite: true });

            // We need to save this path to .env so next run finds it
            envUpdates['EXTENSION_PRIVATE_KEY_PATH'] = keyPathStr;
            isKeyExisting = true; // We have it now
        }

        // 4. Calculate Extension ID from Key
        if (isKeyExisting) {
            const calcId = getExtensionIdFromPem(keyPath);
            // If .env is empty or different, update it
            if (process.env.EXTENSION_ID !== calcId) {
                console.log(`   > Calculated New Extension ID: ${calcId}`);
                envUpdates['EXTENSION_ID'] = calcId;
            }
        }

        // 5. Flush updates to .env
        if (Object.keys(envUpdates).length > 0) {
            await updateEnvFile(envUpdates);
        }

    } catch (e) {
        console.error('   ! Pack failed. Ensure Google Chrome is installed and accessible in PATH.');
        console.error('   ! Error details:', e.message);
    }
}

async function generateUpdateManifest(version) {
    console.log('📝 Generating updates.xml...');

    // Re-read process.env in case it was updated by handleCrxPacking
    const appId = process.env.EXTENSION_ID;
    const projectId = process.env.FIREBASE_PROJECT_ID;

    if (!appId) {
        console.error('   ! ERROR: EXTENSION_ID is not set. updates.xml will be invalid.');
        return;
    }

    const codebase = process.env.CRX_URL || `https://${projectId}.web.app/${CONFIG.crxName}`;

    const xmlContent = `<?xml version='1.0' encoding='UTF-8'?>
<gupdate xmlns='http://www.google.com/update2/response' protocol='2.0'>
  <app appid='${appId}'>
    <updatecheck codebase='${codebase}' version='${version}' />
  </app>
</gupdate>`;

    await fs.writeFile(path.join(CONFIG.publicDir, 'updates.xml'), xmlContent);
    console.log(`   > Success! updates.xml created.`);
    console.log(`     - Version: ${version}`);
    console.log(`     - App ID:  ${appId}`);
    console.log(`     - URL:     ${codebase}`);
}

// --- HELPERS ---

function getExtensionIdFromPem(pemPath) {
    const privateKey = fs.readFileSync(pemPath);
    // FIX: Use crypto.createPublicKey directly on the PEM string/buffer
    const publicKey = crypto.createPublicKey(privateKey);

    // Export DER encoded SubjectPublicKeyInfo
    const der = publicKey.export({ format: 'der', type: 'spki' });

    // SHA-256 Hash
    const hash = crypto.createHash('sha256').update(der).digest('hex');
    const first32 = hash.slice(0, 32);

    // Convert 0-9a-f to Chrome's alphabet (a-p)
    let id = "";
    for (const char of first32) {
        const code = parseInt(char, 16);
        id += String.fromCharCode(97 + code);
    }
    return id;
}

async function updateEnvFile(updates) {
    const envPath = path.resolve('.env');
    let envContent = '';

    if (await fs.pathExists(envPath)) {
        envContent = await fs.readFile(envPath, 'utf8');
    }

    for (const [key, value] of Object.entries(updates)) {
        // Update memory
        process.env[key] = value;

        const regex = new RegExp(`^${key}=.*`, 'm');
        if (regex.test(envContent)) {
            envContent = envContent.replace(regex, `${key}=${value}`);
        } else {
            if (envContent && !envContent.endsWith('\n')) envContent += '\n';
            envContent += `${key}=${value}\n`;
        }
    }

    await fs.writeFile(envPath, envContent);
    console.log('   💾 Updated .env file with new configuration.');
}

function zipDirectory(source, out) {
    const archive = archiver('zip', { zlib: { level: 9 } });
    const stream = fs.createWriteStream(out);
    return new Promise((resolve, reject) => {
        archive.directory(source, false).on('error', err => reject(err)).pipe(stream);
        stream.on('close', () => resolve());
        archive.finalize();
    });
}

build().catch(err => console.error(err));
