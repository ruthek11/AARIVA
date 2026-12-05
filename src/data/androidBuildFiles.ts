export interface AndroidProjectFile {
  id: string;
  path: string;
  name: string;
  folder: 'Gradle & Config' | 'Manifest' | 'Kotlin Core' | 'Audio & Voice' | 'Compose UI' | 'Tests & Firmware';
  language: 'kotlin' | 'xml' | 'toml' | 'properties' | 'cpp' | 'text';
  summary: string;
  fixesCount: number;
  content: string;
}

export const ANDROID_BUILD_FILES: AndroidProjectFile[] = [
  {
    id: 'local-properties-example',
    path: 'local.properties.example',
    name: 'local.properties.example',
    folder: 'Gradle & Config',
    language: 'properties',
    summary: 'Copy to local.properties (gitignored) and paste your Gemini API key here.',
    fixesCount: 1,
    content: `# Copy this file to local.properties in the project root.
# local.properties is gitignored so your API key is never committed to GitHub.
#
# Get a key from Google AI Studio and paste it below (no quotes required):
GEMINI_API_KEY=YOUR_GEMINI_API_KEY_HERE

# Android Studio sets sdk.dir automatically when you open the project:
# sdk.dir=/Users/yourname/Library/Android/sdk
`,
  },
  {
    id: 'gitignore',
    path: '.gitignore',
    name: '.gitignore',
    folder: 'Gradle & Config',
    language: 'text',
    summary: 'Ensures local.properties, Gradle caches, and build outputs stay out of version control.',
    fixesCount: 1,
    content: `*.iml
.gradle
/local.properties
/.idea/caches
/.idea/libraries
/.idea/modules.xml
/.idea/workspace.xml
/.idea/navEditor.xml
/.idea/assetWizardSettings.xml
.DS_Store
/build
/app/build
/captures
.externalNativeBuild
.cxx
*.keystore
*.jks
`,
  },
  {
    id: 'app-build-gradle',
    path: 'app/build.gradle.kts',
    name: 'app/build.gradle.kts',
    folder: 'Gradle & Config',
    language: 'kotlin',
    summary: 'Stable SDK 35 config, unified com.example.blindvision namespace, and safe local.properties key injection.',
    fixesCount: 4,
    content: `import java.util.Properties

plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.android)
    alias(libs.plugins.kotlin.compose)
}

// Safely read GEMINI_API_KEY from gitignored local.properties (or CI environment variable).
val localProps = Properties().apply {
    val file = rootProject.file("local.properties")
    if (file.exists()) {
        file.inputStream().use { load(it) }
    }
}

val rawGeminiKey = (
    localProps.getProperty("GEMINI_API_KEY")
        ?: System.getenv("GEMINI_API_KEY")
        ?: ""
).trim().removeSurrounding("\\"")

val escapedGeminiKey = rawGeminiKey
    .replace("\\\\", "\\\\\\\\")
    .replace("\\"", "\\\\\\"")

android {
    namespace = "com.example.blindvision"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.example.blindvision"
        minSdk = 26
        targetSdk = 35
        versionCode = 2
        versionName = "2.0.0"

        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"

        // Injected at build time into BuildConfig.GEMINI_API_KEY (never hardcode here!)
        buildConfigField("String", "GEMINI_API_KEY", "\\"$escapedGeminiKey\\"")
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
        }
    }

    buildFeatures {
        compose = true
        buildConfig = true
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlin {
        jvmToolchain(17)
    }

    packaging {
        resources {
            excludes += "/META-INF/{AL2.0,LGPL2.1}"
        }
    }
}

dependencies {
    implementation(libs.androidx.core.ktx)
    implementation(libs.androidx.lifecycle.runtime.ktx)
    implementation(libs.androidx.lifecycle.runtime.compose)
    implementation(libs.androidx.activity.compose)

    // Jetpack Compose (managed by BOM)
    implementation(platform(libs.androidx.compose.bom))
    implementation(libs.androidx.compose.ui)
    implementation(libs.androidx.compose.ui.graphics)
    implementation(libs.androidx.compose.ui.tooling.preview)
    implementation(libs.androidx.compose.material3)

    // Coroutines for non-blocking MJPEG, VL53L0X polling, and Gemini REST calls
    implementation(libs.kotlinx.coroutines.android)

    // Reliable HTTP client (replaces deprecated generativeai:0.9.0 and raw byte-by-byte sockets)
    implementation(libs.okhttp)

    debugImplementation(libs.androidx.compose.ui.tooling)
    testImplementation(libs.junit)
    androidTestImplementation(libs.androidx.junit)
    androidTestImplementation(libs.androidx.espresso.core)
}
`,
  },
  {
    id: 'libs-versions-toml',
    path: 'gradle/libs.versions.toml',
    name: 'libs.versions.toml',
    folder: 'Gradle & Config',
    language: 'toml',
    summary: 'Replaces invalid future AGP 9.5.3 / JVM 25 entries with stable, verified Android Studio versions.',
    fixesCount: 2,
    content: `[versions]
agp = "8.7.3"
kotlin = "2.0.21"
coreKtx = "1.15.0"
lifecycle = "2.8.7"
activityCompose = "1.10.0"
composeBom = "2025.02.00"
coroutines = "1.9.0"
okhttp = "4.12.0"
junit = "4.13.2"
androidxJunit = "1.2.1"
espressoCore = "3.6.1"

[libraries]
androidx-core-ktx = { group = "androidx.core", name = "core-ktx", version.ref = "coreKtx" }
androidx-lifecycle-runtime-ktx = { group = "androidx.lifecycle", name = "lifecycle-runtime-ktx", version.ref = "lifecycle" }
androidx-lifecycle-runtime-compose = { group = "androidx.lifecycle", name = "lifecycle-runtime-compose", version.ref = "lifecycle" }
androidx-activity-compose = { group = "androidx.activity", name = "activity-compose", version.ref = "activityCompose" }
androidx-compose-bom = { group = "androidx.compose", name = "compose-bom", version.ref = "composeBom" }
androidx-compose-ui = { group = "androidx.compose.ui", name = "ui" }
androidx-compose-ui-graphics = { group = "androidx.compose.ui", name = "ui-graphics" }
androidx-compose-ui-tooling = { group = "androidx.compose.ui", name = "ui-tooling" }
androidx-compose-ui-tooling-preview = { group = "androidx.compose.ui", name = "ui-tooling-preview" }
androidx-compose-material3 = { group = "androidx.compose.material3", name = "material3" }
kotlinx-coroutines-android = { group = "org.jetbrains.kotlinx", name = "kotlinx-coroutines-android", version.ref = "coroutines" }
okhttp = { group = "com.squareup.okhttp3", name = "okhttp", version.ref = "okhttp" }
junit = { group = "junit", name = "junit", version.ref = "junit" }
androidx-junit = { group = "androidx.test.ext", name = "junit", version.ref = "androidxJunit" }
androidx-espresso-core = { group = "androidx.test.espresso", name = "espresso-core", version.ref = "espressoCore" }

[plugins]
android-application = { id = "com.android.application", version.ref = "agp" }
kotlin-android = { id = "org.jetbrains.kotlin.android", version.ref = "kotlin" }
kotlin-compose = { id = "org.jetbrains.kotlin.plugin.compose", version.ref = "kotlin" }
`,
  },
  {
    id: 'root-build-gradle',
    path: 'build.gradle.kts',
    name: 'build.gradle.kts',
    folder: 'Gradle & Config',
    language: 'kotlin',
    summary: 'Root Gradle plugin declarations aligned with libs.versions.toml.',
    fixesCount: 1,
    content: `plugins {
    alias(libs.plugins.android.application) apply false
    alias(libs.plugins.kotlin.android) apply false
    alias(libs.plugins.kotlin.compose) apply false
}
`,
  },
  {
    id: 'settings-gradle',
    path: 'settings.gradle.kts',
    name: 'settings.gradle.kts',
    folder: 'Gradle & Config',
    language: 'kotlin',
    summary: 'Repository setup for Google Maven and Maven Central.',
    fixesCount: 0,
    content: `pluginManagement {
    repositories {
        google {
            content {
                includeGroupByRegex("com\\\\.android.*")
                includeGroupByRegex("com\\\\.google.*")
                includeGroupByRegex("androidx.*")
            }
        }
        mavenCentral()
        gradlePluginPortal()
    }
}

dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        mavenCentral()
    }
}

rootProject.name = "OptiGuide"
include(":app")
`,
  },
  {
    id: 'android-manifest',
    path: 'app/src/main/AndroidManifest.xml',
    name: 'AndroidManifest.xml',
    folder: 'Manifest',
    language: 'xml',
    summary: 'INTERNET, RECORD_AUDIO, VIBRATE permissions, cleartext LAN ESP32 traffic, and SpeechRecognizer queries.',
    fixesCount: 1,
    content: `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">

    <uses-permission android:name="android.permission.INTERNET" />
    <uses-permission android:name="android.permission.ACCESS_NETWORK_STATE" />
    <uses-permission android:name="android.permission.RECORD_AUDIO" />
    <uses-permission android:name="android.permission.VIBRATE" />

    <!-- Required on Android 11+ (API 30+) to bind system speech recognition & TTS -->
    <queries>
        <intent>
            <action android:name="android.speech.RecognitionService" />
        </intent>
        <intent>
            <action android:name="android.intent.action.TTS_SERVICE" />
        </intent>
    </queries>

    <application
        android:allowBackup="false"
        android:label="OptiGuide"
        android:supportsRtl="true"
        android:theme="@android:style/Theme.Material.NoActionBar"
        android:usesCleartextTraffic="true">

        <activity
            android:name=".MainActivity"
            android:exported="true"
            android:configChanges="orientation|screenSize|keyboardHidden"
            android:screenOrientation="portrait">
            <intent-filter>
                <action android:name="android.intent.action.MAIN" />
                <category android:name="android.intent.category.LAUNCHER" />
            </intent-filter>
        </activity>

    </application>
</manifest>
`,
  },
  {
    id: 'esp32-firmware',
    path: 'firmware/esp32_cam_vl53.ino',
    name: 'esp32_cam_vl53.ino',
    folder: 'Tests & Firmware',
    language: 'cpp',
    summary: 'AI-Thinker ESP32-CAM + VL53L0X/1X firmware serving :81/stream (MJPEG) and :80/distance JSON with CORS.',
    fixesCount: 0,
    content: `/*
 * OptiGuide Firmware — AI-Thinker ESP32-CAM + VL53L0X (I2C on GPIO 14/15)
 *
 * Endpoints:
 *   - http://<ESP_IP>:81/stream    -> Live MJPEG video stream (QVGA 320x240)
 *   - http://<ESP_IP>/distance     -> JSON {"mm": 1420} with CORS headers
 *
 * Wiring (AI-Thinker ESP32-CAM):
 *   VL53L0X VCC -> 3.3V (do NOT share noisy 5V rail without regulator)
 *   VL53L0X GND -> GND
 *   VL53L0X SDA -> GPIO 14
 *   VL53L0X SCL -> GPIO 15
 *   (Avoid GPIO 12 because it is a flash-voltage boot strapping pin.)
 */

#include "esp_camera.h"
#include "esp_http_server.h"
#include <WiFi.h>
#include <Wire.h>
#include <VL53L0X.h> // Pololu VL53L0X library (or swap for VL53L1X)

const char* WIFI_SSID = "YOUR_WIFI_SSID";
const char* WIFI_PASS = "YOUR_WIFI_PASSWORD";

#define I2C_SDA_PIN 14
#define I2C_SCL_PIN 15

// AI-Thinker OV2640 pin map
#define PWDN_GPIO_NUM     32
#define RESET_GPIO_NUM    -1
#define XCLK_GPIO_NUM      0
#define SIOD_GPIO_NUM     26
#define SIOC_GPIO_NUM     27
#define Y9_GPIO_NUM       35
#define Y8_GPIO_NUM       34
#define Y7_GPIO_NUM       39
#define Y6_GPIO_NUM       36
#define Y5_GPIO_NUM       21
#define Y4_GPIO_NUM       19
#define Y3_GPIO_NUM       18
#define Y2_GPIO_NUM        5
#define VSYNC_GPIO_NUM    25
#define HREF_GPIO_NUM     23
#define PCLK_GPIO_NUM     22

#define PART_BOUNDARY "123456789000000000000987654321"
static const char* STREAM_CONTENT_TYPE = "multipart/x-mixed-replace;boundary=" PART_BOUNDARY;
static const char* STREAM_BOUNDARY = "\\r\\n--" PART_BOUNDARY "\\r\\n";
static const char* STREAM_PART = "Content-Type: image/jpeg\\r\\nContent-Length: %u\\r\\n\\r\\n";

VL53L0X tofSensor;
bool sensorReady = false;
httpd_handle_t apiServer = NULL;
httpd_handle_t streamServer = NULL;

static esp_err_t distanceHandler(httpd_req_t* req) {
  int mm = 2000;
  if (sensorReady) {
    uint16_t reading = tofSensor.readRangeContinuousMillimeters();
    if (!tofSensor.timeoutOccurred() && reading > 0 && reading < 8000) {
      mm = (int)reading;
    }
  }
  char json[64];
  snprintf(json, sizeof(json), "{\\"mm\\":%d,\\"ok\\":%s}", mm, sensorReady ? "true" : "false");
  httpd_resp_set_type(req, "application/json");
  httpd_resp_set_hdr(req, "Access-Control-Allow-Origin", "*");
  httpd_resp_set_hdr(req, "Cache-Control", "no-store");
  return httpd_resp_send(req, json, strlen(json));
}

static esp_err_t streamHandler(httpd_req_t* req) {
  camera_fb_t* fb = NULL;
  esp_err_t res = ESP_OK;
  char partBuf[64];

  httpd_resp_set_type(req, STREAM_CONTENT_TYPE);
  httpd_resp_set_hdr(req, "Access-Control-Allow-Origin", "*");

  while (true) {
    fb = esp_camera_fb_get();
    if (!fb) {
      res = ESP_FAIL;
      break;
    }
    res = httpd_resp_send_chunk(req, STREAM_BOUNDARY, strlen(STREAM_BOUNDARY));
    if (res == ESP_OK) {
      size_t hlen = snprintf(partBuf, sizeof(partBuf), STREAM_PART, fb->len);
      res = httpd_resp_send_chunk(req, partBuf, hlen);
    }
    if (res == ESP_OK) {
      res = httpd_resp_send_chunk(req, (const char*)fb->buf, fb->len);
    }
    esp_camera_fb_return(fb);
    if (res != ESP_OK) break;
    delay(60); // ~15 fps keeps ESP32-CAM cool & Wi-Fi stable
  }
  return res;
}

void setup() {
  Serial.begin(115200);

  // Use secondary I2C bus (Wire1) so we don't collide with camera SCCB on pins 26/27
  Wire1.begin(I2C_SDA_PIN, I2C_SCL_PIN, 400000);
  tofSensor.setBus(&Wire1);
  tofSensor.setTimeout(250);
  if (tofSensor.init()) {
    tofSensor.startContinuous(50);
    sensorReady = true;
    Serial.println("VL53L0X ready on GPIO 14/15");
  } else {
    Serial.println("VL53L0X not detected — check SDA=14, SCL=15, 3.3V");
  }

  camera_config_t config = {};
  config.ledc_channel = LEDC_CHANNEL_0;
  config.ledc_timer = LEDC_TIMER_0;
  config.pin_d0 = Y2_GPIO_NUM;
  config.pin_d1 = Y3_GPIO_NUM;
  config.pin_d2 = Y4_GPIO_NUM;
  config.pin_d3 = Y5_GPIO_NUM;
  config.pin_d4 = Y6_GPIO_NUM;
  config.pin_d5 = Y7_GPIO_NUM;
  config.pin_d6 = Y8_GPIO_NUM;
  config.pin_d7 = Y9_GPIO_NUM;
  config.pin_xclk = XCLK_GPIO_NUM;
  config.pin_pclk = PCLK_GPIO_NUM;
  config.pin_vsync = VSYNC_GPIO_NUM;
  config.pin_href = HREF_GPIO_NUM;
  config.pin_sccb_sda = SIOD_GPIO_NUM;
  config.pin_sccb_scl = SIOC_GPIO_NUM;
  config.pin_pwdn = PWDN_GPIO_NUM;
  config.pin_reset = RESET_GPIO_NUM;
  config.xclk_freq_hz = 20000000;
  config.pixel_format = PIXFORMAT_JPEG;
  config.frame_size = FRAMESIZE_QVGA; // 320x240 for fast Gemini upload
  config.jpeg_quality = 14;
  config.fb_count = 2;
  config.grab_mode = CAMERA_GRAB_LATEST;

  if (esp_camera_init(&config) != ESP_OK) {
    Serial.println("Camera init failed!");
    return;
  }

  WiFi.begin(WIFI_SSID, WIFI_PASS);
  WiFi.setSleep(false);
  while (WiFi.status() != WL_CONNECTED) {
    delay(400);
    Serial.print(".");
  }
  Serial.printf("\\nStream:   http://%s:81/stream\\n", WiFi.localIP().toString().c_str());
  Serial.printf("Distance: http://%s/distance\\n", WiFi.localIP().toString().c_str());

  httpd_config_t apiCfg = HTTPD_DEFAULT_CONFIG();
  apiCfg.server_port = 80;
  if (httpd_start(&apiServer, &apiCfg) == ESP_OK) {
    httpd_uri_t distUri = { "/distance", HTTP_GET, distanceHandler, NULL };
    httpd_register_uri_handler(apiServer, &distUri);
  }

  httpd_config_t streamCfg = HTTPD_DEFAULT_CONFIG();
  streamCfg.server_port = 81;
  streamCfg.ctrl_port += 1;
  if (httpd_start(&streamServer, &streamCfg) == ESP_OK) {
    httpd_uri_t streamUri = { "/stream", HTTP_GET, streamHandler, NULL };
    httpd_register_uri_handler(streamServer, &streamUri);
  }
}

void loop() {
  delay(1000);
}
`,
  },
];
