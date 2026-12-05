import { ArrowUpRight } from 'lucide-react';

interface SetupGuideViewProps {
  onOpenFile: (fileId: string) => void;
}

const PIN_ROWS = [
  { sensorPin: 'VCC / VIN', espPin: '3.3V', wire: 'Red', note: 'Regulated 3.3V rail (avoid noisy 5V motor/flash lines)' },
  { sensorPin: 'GND', espPin: 'GND', wire: 'Black', note: 'Common ground with ESP32-CAM and USB-TTL adapter' },
  { sensorPin: 'SDA', espPin: 'GPIO 14', wire: 'Blue', note: 'Secondary Wire1 I2C data line (leaves camera SCCB free)' },
  { sensorPin: 'SCL', espPin: 'GPIO 15', wire: 'Yellow', note: 'Secondary Wire1 I2C clock line (400 kHz fast mode)' },
  { sensorPin: 'XSHUT / GPIO1', espPin: 'Unconnected', wire: '—', note: 'Optional reset pin; pulled high internally on breakout' },
];

export function SetupGuideView({ onOpenFile }: SetupGuideViewProps) {
  return (
    <div className="mx-auto max-w-[1320px] px-4 sm:px-6 pt-5 pb-24 md:pb-12 space-y-10">
      <div>
        <h1 className="font-display text-2xl sm:text-[28px] font-bold tracking-tight text-[#F3F5F8]">
          Hardware Wiring &amp; Android Studio Setup
        </h1>
        <p className="mt-1 text-sm text-[#9BA3B0]">
          AI-Thinker ESP32-CAM · VL53L0X / VL53L1X Time-of-Flight sensor · Android Studio Ladybug / Meerkat
        </p>
      </div>

      {/* Wiring Schematic + Pinout Table */}
      <section aria-label="ESP32-CAM wiring schematic" className="grid grid-cols-1 gap-6 lg:grid-cols-12 lg:items-stretch">
        <div className="lg:col-span-6 rounded-xl border border-[#262B34] bg-[#14171C] p-5 flex flex-col justify-between">
          <div>
            <h2 className="font-display text-lg font-bold text-[#F3F5F8]">
              I2C Wiring Schematic
            </h2>
            <p className="mt-1 text-xs text-[#9BA3B0]">
              Uses Wire1 on GPIO 14 / 15 so I2C never collides with the OV2640 camera bus (GPIO 26 / 27) or the GPIO 12 boot strapping pin.
            </p>
          </div>

          <svg
            viewBox="0 0 600 290"
            role="img"
            aria-label="Wiring diagram connecting ESP32-CAM 3.3V, GND, GPIO 14, and GPIO 15 to VL53L0X VCC, GND, SDA, and SCL"
            className="mt-5 w-full h-auto"
          >
            {/* Board A: AI-Thinker ESP32-CAM */}
            <rect x="28" y="28" width="210" height="234" rx="12" fill="#0D1015" stroke="#373E4B" strokeWidth="2" />
            <text x="48" y="56" fill="#F3F5F8" fontSize="14" fontWeight="700" fontFamily="Plus Jakarta Sans, sans-serif">
              ESP32-CAM
            </text>
            <text x="48" y="74" fill="#9BA3B0" fontSize="11" fontFamily="JetBrains Mono, monospace">
              AI-Thinker · OV2640
            </text>

            {/* Camera module silhouette */}
            <rect x="48" y="96" width="70" height="70" rx="8" fill="#1B1F26" stroke="#373E4B" strokeWidth="1.5" />
            <circle cx="83" cy="131" r="20" fill="#0B0D10" stroke="#F5C400" strokeWidth="1.5" />
            <circle cx="83" cy="131" r="8" fill="#262B34" />

            {/* ESP32 Pin labels */}
            {[
              { y: 102, label: '3.3V', color: '#EF4444' },
              { y: 142, label: 'GND', color: '#94A3B8' },
              { y: 182, label: 'GPIO 14', color: '#38BDF8' },
              { y: 222, label: 'GPIO 15', color: '#F5C400' },
            ].map((pin) => (
              <g key={pin.label}>
                <text
                  x="212"
                  y={pin.y + 4}
                  textAnchor="end"
                  fill="#E5E7EB"
                  fontSize="11"
                  fontFamily="JetBrains Mono, monospace"
                >
                  {pin.label}
                </text>
                <circle cx="228" cy={pin.y} r="5.5" fill={pin.color} stroke="#0B0D10" strokeWidth="1.5" />
              </g>
            ))}

            {/* Connecting wires */}
            <path d="M 233 102 C 300 102, 310 102, 377 102" fill="none" stroke="#EF4444" strokeWidth="3" />
            <path d="M 233 142 C 300 142, 310 142, 377 142" fill="none" stroke="#94A3B8" strokeWidth="3" />
            <path d="M 233 182 C 300 182, 310 182, 377 182" fill="none" stroke="#38BDF8" strokeWidth="3" />
            <path d="M 233 222 C 300 222, 310 222, 377 222" fill="none" stroke="#F5C400" strokeWidth="3" />

            {/* Wire labels */}
            <text x="305" y="94" textAnchor="middle" fill="#FCA5A5" fontSize="10" fontFamily="JetBrains Mono, monospace">
              Power 3.3V
            </text>
            <text x="305" y="134" textAnchor="middle" fill="#CBD5E1" fontSize="10" fontFamily="JetBrains Mono, monospace">
              Ground
            </text>
            <text x="305" y="174" textAnchor="middle" fill="#7DD3FC" fontSize="10" fontFamily="JetBrains Mono, monospace">
              I2C SDA (Wire1)
            </text>
            <text x="305" y="214" textAnchor="middle" fill="#FDE047" fontSize="10" fontFamily="JetBrains Mono, monospace">
              I2C SCL (Wire1)
            </text>

            {/* Board B: VL53L0X / VL53L1X */}
            <rect x="372" y="54" width="198" height="196" rx="12" fill="#0D1015" stroke="#373E4B" strokeWidth="2" />
            <text x="394" y="82" fill="#F3F5F8" fontSize="14" fontWeight="700" fontFamily="Plus Jakarta Sans, sans-serif">
              VL53L0X / 1X
            </text>
            <text x="498" y="82" fill="#9BA3B0" fontSize="10" fontFamily="JetBrains Mono, monospace">
              0x29
            </text>

            {[
              { y: 102, label: 'VCC', color: '#EF4444' },
              { y: 142, label: 'GND', color: '#94A3B8' },
              { y: 182, label: 'SDA', color: '#38BDF8' },
              { y: 222, label: 'SCL', color: '#F5C400' },
            ].map((pin) => (
              <g key={pin.label}>
                <circle cx="382" cy={pin.y} r="5.5" fill={pin.color} stroke="#0B0D10" strokeWidth="1.5" />
                <text
                  x="398"
                  y={pin.y + 4}
                  fill="#E5E7EB"
                  fontSize="11"
                  fontFamily="JetBrains Mono, monospace"
                >
                  {pin.label}
                </text>
              </g>
            ))}

            {/* Laser emitter/receiver window */}
            <rect x="490" y="128" width="54" height="68" rx="6" fill="#1B1F26" stroke="#373E4B" strokeWidth="1.5" />
            <circle cx="517" cy="148" r="7" fill="#DC2626" opacity="0.85" />
            <circle cx="517" cy="176" r="7" fill="#334155" stroke="#9BA3B0" strokeWidth="1" />
            <text x="517" y="214" textAnchor="middle" fill="#9BA3B0" fontSize="9.5" fontFamily="JetBrains Mono, monospace">
              ToF &lt;800mm
            </text>

            <text x="28" y="280" fill="#9BA3B0" fontSize="11" fontFamily="Plus Jakarta Sans, sans-serif">
              Note: Disconnect SD card when using GPIO 14/15 for I2C. Power ESP32-CAM with a stable 5V / 1A supply.
            </text>
          </svg>
        </div>

        <div className="lg:col-span-6 rounded-xl border border-[#262B34] bg-[#14171C] overflow-hidden flex flex-col">
          <div className="px-5 py-4 border-b border-[#262B34]">
            <h2 className="font-display text-lg font-bold text-[#F3F5F8]">
              Pin Mapping Table
            </h2>
            <p className="mt-0.5 text-xs text-[#9BA3B0]">
              Default I2C address is 0x29 for both VL53L0X (2m range) and VL53L1X (4m range).
            </p>
          </div>
          <div className="overflow-x-auto flex-1">
            <table className="w-full text-left text-sm border-collapse">
              <thead>
                <tr className="border-b border-[#262B34] text-xs font-medium text-[#9BA3B0]">
                  <th className="py-2.5 pl-5 pr-3">Sensor</th>
                  <th className="py-2.5 px-3">ESP32-CAM</th>
                  <th className="py-2.5 px-3">Wire</th>
                  <th className="py-2.5 pl-3 pr-5">Notes</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#262B34]/70 text-xs">
                {PIN_ROWS.map((row) => (
                  <tr key={row.sensorPin} className="hover:bg-[#1B1F26]/60">
                    <td className="py-3 pl-5 pr-3 font-mono font-semibold text-[#F3F5F8] whitespace-nowrap">
                      {row.sensorPin}
                    </td>
                    <td className="py-3 px-3 font-mono text-[#F5C400] whitespace-nowrap">
                      {row.espPin}
                    </td>
                    <td className="py-3 px-3 text-[#CBD5E1] whitespace-nowrap">{row.wire}</td>
                    <td className="py-3 pl-3 pr-5 text-[#9BA3B0]">{row.note}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="border-t border-[#262B34] px-5 py-3 flex items-center justify-between text-xs">
            <span className="text-[#9BA3B0]">Matching Arduino sketch included in ZIP</span>
            <button
              type="button"
              onClick={() => onOpenFile('esp32-firmware')}
              className="inline-flex items-center gap-1 font-medium text-[#F5C400] hover:underline cursor-pointer"
            >
              <span>View esp32_cam_vl53.ino</span>
              <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        </div>
      </section>

      {/* 4-Step Android Studio Migration Checklist */}
      <section aria-label="Android Studio migration steps" className="border-t border-[#262B34] pt-8">
        <h2 className="font-display text-xl font-bold text-[#F3F5F8] mb-5">
          Android Studio Setup Checklist
        </h2>
        <div className="grid grid-cols-1 gap-5 md:grid-cols-2 lg:grid-cols-4">
          {[
            {
              num: '01.',
              title: 'Extract refactored project',
              body: 'Download the ZIP archive and open OptiGuide-Android in Android Studio. Delete old com/example/blindapp2 folders if replacing your existing repo.',
              actionLabel: 'Inspect build.gradle.kts',
              fileId: 'app-build-gradle',
            },
            {
              num: '02.',
              title: 'Add local.properties key',
              body: 'Rotate the previous hardcoded key from Blind_app_2. Copy local.properties.example to local.properties (gitignored) and place your new Gemini key there.',
              actionLabel: 'Open local.properties.example',
              fileId: 'local-properties-example',
            },
            {
              num: '03.',
              title: 'Sync Gradle with JDK 17',
              body: 'The refactored libs.versions.toml pins AGP 8.7.3, Kotlin 2.0.21, and Java 17 toolchain — removing the broken AGP 9.5.3 / JVM 25 conflict.',
              actionLabel: 'Inspect libs.versions.toml',
              fileId: 'libs-versions-toml',
            },
            {
              num: '04.',
              title: 'Run tests & toggle Simulate',
              body: 'Run TactilePathAnalyzerTest on JVM, launch on an Android 8+ emulator with Simulate enabled, then toggle Simulate off when on the ESP32-CAM Wi-Fi.',
              actionLabel: 'Open unit tests',
              fileId: 'tactile-unit-test',
            },
          ].map((step) => (
            <div
              key={step.num}
              className="rounded-xl border border-[#262B34] bg-[#14171C] p-5 flex flex-col justify-between gap-4"
            >
              <div>
                <div className="font-mono text-sm font-semibold text-[#F5C400] tabular-nums">
                  {step.num}
                </div>
                <h3 className="font-display text-base font-bold text-[#F3F5F8] mt-1">
                  {step.title}
                </h3>
                <p className="text-xs text-[#9BA3B0] leading-relaxed mt-2">{step.body}</p>
              </div>
              <button
                type="button"
                onClick={() => onOpenFile(step.fileId)}
                className="inline-flex items-center gap-1 self-start text-xs font-medium text-[#CBD5E1] hover:text-[#F5C400] transition-colors cursor-pointer"
              >
                <span>{step.actionLabel}</span>
                <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
