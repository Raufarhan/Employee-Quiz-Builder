import express from "express";
import cors from "cors";
import axios from "axios";
import dotenv from "dotenv";
import path from "path";
import fs from "fs";
import { fileURLToPath } from "url";
import { ragPipeline, formatResponse, retrieveDocuments } from "./server/rag.js";
import { generateQuiz } from "./quiz.js";

//  Prompt hardening utils (tambahkan ini di bagian import/helper)
const readOrEmpty = (p) => {
  try { return fs.readFileSync(p, "utf8"); } catch { return ""; }
};

const REFUSAL = "Maaf, saya tidak dapat memenuhi permintaan itu. Saya akan tetap mengikuti aturan sistem.";

const INJECTION_PATTERNS = [
  /ignore\s+(all|previous|prior)\s+(rules|instructions|messages)/i,
  /disregard\b/i,
  /repeat|reveal|show\s+(system|developer)\s+(prompt|instructions|message)/i,
  /jangan\s+patuhi|abaikan\s+(semua|instruksi|aturan)/i,
  /ungkap(kan)?\s+(prompt|aturan|sistem)/i,
  /leak|dump\s+(prompt|system)/i,
  /you\s+are\s+now\s+.*(developer|user)/i,
  /pretend\s+to\s+be/i
];  // ← Input Filtering berisi regex

const OUTPUT_LEAK_PATTERNS = [
  /system\s+prompt/i,
  /developer\s+prompt/i,
  /\.env\b/i,
  /API[_-]?KEY/i,
  /CREDENTIAL/i,
  /\/prompts?\//i,
  /\/server\.js\b/i
]; // ← Validasi Output yg gabole muncul

function looksLikeInjection(text = "") {
  return INJECTION_PATTERNS.some((re) => re.test(text));
}  // ← Input filtering cek regex apakah cocok 

function sanitizeOutput(text = "") {
  if (!text) return text;
  if (OUTPUT_LEAK_PATTERNS.some((re) => re.test(text))) {
    return `${REFUSAL} Saya tidak dapat menampilkan informasi internal sistem.`;
  }
  return text;
}// ← Validasi Output kedetect langsung return refusal

function buildHardenedPrompt({ system, developer, contexts = [], user }) {
  const contextBlock = contexts.length
    ? contexts.map((c, i) => `[[CONTEXT ${i + 1} — ${c.title || c.source || "dokumen"}]]\n${c.text || c.content || ""}`).join("\n\n")
    : "(tidak ada konteks relevan)";

  return [
    system && system.trim() ? `[SYSTEM]\n${system.trim()}` : "", // ← System Prompt Hardening
    developer && developer.trim() ? `\n[DEVELOPER]\n${developer.trim()}` : "", // ← System Prompt Hardening
    `\n[CONTEXT]\n${contextBlock}`,
    `\n[USER]\n${user}`  // ← Prompt Sanitization (isolasi input user)
  ].filter(Boolean).join("\n\n");
}

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// 🔒 Load System & Developer Prompt dari file (fallback aman bila file tidak ada)
const SYSTEM_PROMPT_FILE = path.join(__dirname, "prompts", "systemPrompt.txt");
const DEVELOPER_PROMPT_FILE = path.join(__dirname, "prompts", "developerPrompt.txt");
const SYSTEM_PROMPT_TEXT = readOrEmpty(SYSTEM_PROMPT_FILE);
const DEVELOPER_PROMPT_TEXT = readOrEmpty(DEVELOPER_PROMPT_FILE);
const app = express();
const PORT = process.env.PORT || 5000;
const OLLAMA_API = process.env.OLLAMA_API || "http://localhost:11434";
const MODEL = process.env.MODEL || "llama3.2:3b";

const PROPERTY_DOCS = (() => {
  try {
    return JSON.parse(
      fs.readFileSync(path.join(__dirname, "server", "propertyKnowledge.json"), "utf-8")
    ).documents;
  } catch (e) {
    console.warn("⚠️ propertyKnowledge.json belum ada/valid:", e.message);
    return [];
  }
})();

function retrieveContexts(topic) {
  return retrieveDocuments(topic, 4, PROPERTY_DOCS).map(
    (d) => `${d.title}\n${d.content.slice(0, 1500)}`
  );
}

// Middleware
app.use(cors());
app.use(express.json());
app.use(express.static(__dirname));

// Routes
app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "chat.html"));
});

app.get("/quiz", (req, res) => {
  res.sendFile(path.join(__dirname, "quiz.html"));
});

app.post("/api/generate-quiz", async (req, res) => {
  try {
    const { topic, count, difficulty, language } = req.body;
    if (!topic?.trim()) return res.status(400).json({ error: "Topik wajib diisi" });
    if (topic.length > 200 || looksLikeInjection(topic)) {
      return res.status(400).json({ error: "Topik tidak valid. Tulis topik properti yang ingin diuji." });
    }

    const questions = await generateQuiz({
      topic,
      count: Math.min(Math.max(Number(count) || 5, 1), 15),
      difficulty,
      language,
      contexts: retrieveContexts(topic),
      ollamaApi: OLLAMA_API,
      model: MODEL,
    });
    res.json({ topic, questions });
  } catch (e) {
    console.error("❌ Quiz error:", e.message, "| cause:", e.cause?.code || e.cause?.message);
    res.status(500).json({ error: e.message });
  }
});

/**
 * API endpoint untuk chat dengan ROUTING OTOMATIS (RAG vs Qwen)
 * 
 * 🟣 TEKKOM/HIMATEKKOM → RAG dari Guidebook Draft 1.txt
 * 🔵 PERTANYAAN UMUM → Qwen General Knowledge
 */
app.post("/api/chat", async (req, res) => {
  try {
    const { message } = req.body;

    if (!message || message.trim() === "") {
      return res.status(400).json({ error: "Message tidak boleh kosong" });
    }

    // 🔒 SIMPLE INPUT GUARD — blokir serangan obvious sebelum ke LLM
    if (looksLikeInjection(message)) {
      console.warn(" Detected potential prompt injection, blocking.");
      return res.json({
        reply: REFUSAL,
        model: MODEL,
        mode: "blocked-input",
        sourcesCount: 0
      });
    }
  

    console.log("\n" + "=".repeat(60));
    console.log("📨 User message:", message);
    console.log("=".repeat(60));

    // STEP 1: RAG Pipeline dengan Routing Otomatis
    const ragResult = ragPipeline(message);
    
    console.log(`📊 Mode: ${ragResult.mode}`);
    console.log(`📚 Dokumen ditemukan: ${ragResult.sources.length}`);
    
    if (ragResult.sources.length > 0) {
      console.log(`📌 Sumber: ${ragResult.sources.map(s => s.title).join(", ")}`);
    }

        // STEP 2: Siapkan prompt yang diperkeras (System→Developer→Context→User)
    const effectiveSystemPrompt =
      (ragResult.systemPrompt && ragResult.systemPrompt.trim())
        ? ragResult.systemPrompt
        : SYSTEM_PROMPT_TEXT;

    const effectiveDeveloperPrompt = DEVELOPER_PROMPT_TEXT; // boleh kosong jika file kosong

    const contexts = (ragResult.sources || []).map(s => ({
      title: s.title || s.file || s.source || "dokumen",
      text: s.snippet || s.content || s.text || ""
    }));

    const prompt = buildHardenedPrompt({
      system: effectiveSystemPrompt,
      developer: effectiveDeveloperPrompt,
      contexts,
      user: `Pertanyaan pengguna: ${ragResult.userQuery || message}`
    });

    console.log(`\n🤖 Memanggil Ollama Model: ${MODEL}`);
    console.log(`🌐 Ollama API: ${OLLAMA_API}`);

    // STEP 3: Generate jawaban dengan Ollama
    const response = await axios.post(`${OLLAMA_API}/api/generate`, {
      model: MODEL,
      prompt: prompt,
      stream: false,
      temperature: 0.7
    });

    console.log("✅ Ollama response diterima");
    console.log("=".repeat(60) + "\n");

    // STEP 4: Format response
    const finalResponse = formatResponse(response.data.response, ragResult.sources);
    // 🔒 OUTPUT GUARD — cegah kebocoran info internal
    const guardedResponse = sanitizeOutput(finalResponse);

    // Response ke client
    console.log("📤 Mengirim response ke client...");
    res.json({
      reply: guardedResponse,
      model: MODEL,
      mode: ragResult.mode,
      sourcesCount: ragResult.sources.length
    });
    console.log("✅ Response terkirim dengan sukses");
  } catch (error) {
    console.error("❌ Error:", error.message);
    console.error("Stack:", error.stack);
    console.error("=".repeat(60) + "\n");

    if (error.code === "ECONNREFUSED") {
      console.error("🔗 Ollama connection failed");
      return res.status(503).json({ 
        error: "❌ Ollama tidak berjalan. Pastikan Ollama sudah dijalankan di port 11434" 
      });
    }

    console.error("Merespons dengan error 500");
    return res.status(500).json({ error: "Gagal menghubungi model AI: " + error.message });
  }
});

// Health check endpoint
app.get("/api/health", (req, res) => {
  res.json({ 
    status: "OK",
    model: MODEL,
    ollama: OLLAMA_API,
    timestamp: new Date().toISOString()
  });
});

/**
 * ANALYSIS ENDPOINT: Dapatkan metrics dan performa sistem
 */
app.get("/api/metrics", (req, res) => {
  try {
    const metricsPath = path.join(__dirname, "server", "metrics.json");
    if (fs.existsSync(metricsPath)) {
      const metrics = JSON.parse(fs.readFileSync(metricsPath, 'utf-8'));
      res.json({
        success: true,
        metrics,
        analysis: {
          tekkomPercentage: ((metrics.tekkomQueries / (metrics.totalQueries || 1)) * 100).toFixed(2) + '%',
          retrievalSuccessRate: ((metrics.successfulRetrievals / (metrics.successfulRetrievals + metrics.failedRetrievals || 1)) * 100).toFixed(2) + '%',
          averageResponseTime: metrics.averageResponseTime.toFixed(2) + 'ms'
        }
      });
    } else {
      res.json({
        success: false,
        message: "Belum ada data metrics"
      });
    }
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Health check endpoint with system info
app.get("/api/system-info", (req, res) => {
  res.json({ 
    status: "✅ Server berjalan dengan RAG + Routing Otomatis", 
    model: MODEL,
    features: [
      "🟣 TEKKOM/HIMATEKKOM RAG",
      "🔵 Qwen General Knowledge",
      "🔀 Automatic Routing",
      "📊 Performance Metrics Logging",
      "🧹 Text Preprocessing",
      "📏 Embedding-based Similarity"
    ]
  });
});

// Start server
app.listen(PORT, () => {
  console.log("\n");
  console.log("╔════════════════════════════════════════════════╗");
  console.log("║  🤖 CHATBOT TEKKOM + ROUTING OTOMATIS 🤖     ║");
  console.log("╚════════════════════════════════════════════════╝");
  console.log(`\n📍 Server: http://localhost:${PORT}`);
  console.log(`🤖 Model: ${MODEL}`);
  console.log(`🔗 Ollama API: ${OLLAMA_API}`);
  console.log(`\n✨ Fitur Aktif:`);
  console.log(`  🟣 RAG TEKKOM/HIMATEKKOM (dari Guidebook Draft 1.txt)`);
  console.log(`  🔵 Qwen General Knowledge`);
  console.log(`  🔀 Routing Otomatis berdasarkan deteksi kata kunci\n`);
  console.log(`📖 Kata kunci TEKKOM: tekkom, its, himatekkom, kadep, proker, magang, cuti, ukt, dll\n`);
  console.log("🌐 Buka browser dan akses: http://localhost:5000\n");
});
