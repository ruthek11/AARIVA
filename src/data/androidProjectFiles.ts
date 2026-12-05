import { ANDROID_BUILD_FILES, type AndroidProjectFile } from './androidBuildFiles';
import { ANDROID_KOTLIN_CORE_FILES } from './androidKotlinCore';
import { ANDROID_KOTLIN_AUDIO_UI_FILES } from './androidKotlinAudioUi';
import { buildZipArchive } from '../utils/zipBuilder';

export type { AndroidProjectFile };

export const ANDROID_PROJECT_FILES: AndroidProjectFile[] = [
  ...ANDROID_BUILD_FILES,
  ...ANDROID_KOTLIN_CORE_FILES,
  ...ANDROID_KOTLIN_AUDIO_UI_FILES,
];

export const FOLDER_ORDER: AndroidProjectFile['folder'][] = [
  'Gradle & Config',
  'Manifest',
  'Kotlin Core',
  'Audio & Voice',
  'Compose UI',
  'Tests & Firmware',
];

export function downloadAndroidProjectZip(): void {
  const entries = ANDROID_PROJECT_FILES.map((file) => ({
    path: `OptiGuide-Android/${file.path}`,
    content: file.content,
  }));

  entries.push({
    path: 'OptiGuide-Android/README.md',
    content: `# OptiGuide — Refactored Android Studio Project

Clean, modular refactor of \`ruthek11/Blind_app_2\` fixing 12 stability, build, memory, and networking issues.

## Quick Setup
1. Open the \`OptiGuide-Android\` folder in Android Studio.
2. Copy \`local.properties.example\` to \`local.properties\` in the project root.
3. Add your Google AI Studio Gemini API key inside \`local.properties\`:
   \`\`\`properties
   GEMINI_API_KEY=YOUR_GEMINI_API_KEY_HERE
   \`\`\`
4. Sync Gradle (Java 17 toolchain) and run on an emulator or phone.
5. Keep **Simulate** toggled ON to test without hardware, or connect to your AI-Thinker ESP32-CAM IP on the same Wi-Fi network.
`,
  });

  const zipBytes = buildZipArchive(entries);
  const blob = new Blob([zipBytes.buffer as ArrayBuffer], { type: 'application/zip' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = 'OptiGuide-Android-Refactored.zip';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  window.setTimeout(() => URL.revokeObjectURL(url), 4000);
}
