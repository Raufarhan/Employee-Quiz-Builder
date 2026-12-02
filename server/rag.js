import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Load knowledge base
const knowledgebasePath = path.join(__dirname, 'knowledgebase.json');
const knowledgebaseData = JSON.parse(fs.readFileSync(knowledgebasePath, 'utf-8'));

// Initialize metrics logger
const metricsPath = path.join(__dirname, 'metrics.json');
function initializeMetrics() {
  if (!fs.existsSync(metricsPath)) {
    fs.writeFileSync(metricsPath, JSON.stringify({
      totalQueries: 0,
      tekkomQueries: 0,
      generalQueries: 0,
      averageResponseTime: 0,
      successfulRetrievals: 0,
      failedRetrievals: 0,
      queryHistory: []
    }, null, 2));
  }
}

function logMetrics(mode, docsFound, responseTime, query) {
  try {
    let metrics = JSON.parse(fs.readFileSync(metricsPath, 'utf-8'));
    metrics.totalQueries++;
    
    if (mode.includes('RAG')) {
      metrics.tekkomQueries++;
      if (docsFound > 0) metrics.successfulRetrievals++;
      else metrics.failedRetrievals++;
    } else {
      metrics.generalQueries++;
    }
    
    metrics.averageResponseTime = (metrics.averageResponseTime + responseTime) / 2;
    metrics.queryHistory.push({
      timestamp: new Date().toISOString(),
      query: query.substring(0, 50),
      mode,
      docsFound,
      responseTime
    });
    
    // Keep only last 100 queries
    if (metrics.queryHistory.length > 100) {
      metrics.queryHistory = metrics.queryHistory.slice(-100);
    }
    
    fs.writeFileSync(metricsPath, JSON.stringify(metrics, null, 2));
  } catch (error) {
    console.warn('⚠️ Failed to log metrics:', error.message);
  }
}

initializeMetrics();

/**
 * 🎯 KEYWORD ROUTING - Deteksi apakah pertanyaan tentang TEKKOM/HIMATEKKOM
 */
const tekkomKeywords = [
  'tekkom', 'teknik komputer', 'its', 
  'himatekkom', 'himpunan mahasiswa tekkom',
  'kadep', 'wakadep', 'departemen',
  'dagri', 'psdm', 'medinfo', 'eksternal', 'internal',
  'proker', 'program kerja', 'organizational',
  'guidebook', 'aturan', 'struktur organisasi', 'sop',
  'magang', 'cuti', 'drop mata kuliah', 'ukt', 'pembayaran',
  'akademik', 'si akademik', 'persetujuan', 'dosen wali',
  'rekrutmen', 'asisten', 'grader', 'workshop telematika', 'rangkaian digital', 'pemrograman lanjut',
  'dasar pemrograman', 'pengantar robotika', 'sistem mikroprosesor', 'mikrokontroler',
  'libur', 'cuti', 'jadwal libur', 'tanggal libur', 'libur akademik', 'hari libur',
  'sejarah', 'rektor', 'fakultas', 'dekan', 'program studi', 'fteic', 'ftirs', 'ftspk', 'ftk', 'fsad', 'fdkbd', 'vokasi',
  'pimpinan', 'mahasiswa', 'alumni', 'inovasi', 'riset'
];

/**
 * Deteksi apakah pertanyaan menggunakan kata kunci TEKKOM/HIMATEKKOM
 */
export function isTekkkomRelated(query) {
  const queryLower = query.toLowerCase();
  return tekkomKeywords.some(keyword => queryLower.includes(keyword));
}

/**
 * 🧹 PREPROCESSING: Bersihkan teks untuk analisis
 * - Lowercase
 * - Remove punctuation dan special characters
 * - Remove extra whitespace
 * - Tokenization
 */
function preprocessText(text) {
  return text
    .toLowerCase()
    .replace(/[^\w\s]/g, '') // Remove special characters
    .replace(/\s+/g, ' ')    // Remove extra whitespace
    .trim()
    .split(/\s+/);
}

/**
 * 📊 EMBEDDING SIMPLE: Buat vector sederhana dari teks
 * Menggunakan word frequency untuk similarity matching
 */
function createSimpleEmbedding(tokens) {
  const embedding = {};
  tokens.forEach(token => {
    embedding[token] = (embedding[token] || 0) + 1;
  });
  return embedding;
}

/**
 * 📏 SIMILARITY CALCULATION: Cosine similarity antara dua embedding
 */
function cosineSimilarity(embedding1, embedding2) {
  let dotProduct = 0;
  let magnitude1 = 0;
  let magnitude2 = 0;
  
  // Get all unique tokens
  const allTokens = new Set([...Object.keys(embedding1), ...Object.keys(embedding2)]);
  
  // Calculate dot product and magnitudes
  allTokens.forEach(token => {
    const val1 = embedding1[token] || 0;
    const val2 = embedding2[token] || 0;
    dotProduct += val1 * val2;
    magnitude1 += val1 * val1;
    magnitude2 += val2 * val2;
  });
  
  magnitude1 = Math.sqrt(magnitude1);
  magnitude2 = Math.sqrt(magnitude2);
  
  if (magnitude1 === 0 || magnitude2 === 0) return 0;
  
  return dotProduct / (magnitude1 * magnitude2);
}

/**
 * 🔍 HITUNG SIMILARITY: Antara dua string menggunakan embedding vector
 * Improved from simple word matching
 */
function calculateSimilarity(query, text) {
  const queryTokens = preprocessText(query);
  const textTokens = preprocessText(text);
  
  if (queryTokens.length === 0 || textTokens.length === 0) return 0;
  
  const queryEmbedding = createSimpleEmbedding(queryTokens);
  const textEmbedding = createSimpleEmbedding(textTokens);
  
  return cosineSimilarity(queryEmbedding, textEmbedding);
}

/**
 * Retrieve dokumen yang relevan dari knowledge base
 */
export function retrieveDocuments(query, topK = 3, documents = knowledgebaseData.documents) {
  
  // Hitung similarity score untuk setiap dokumen
  const scoredDocs = documents.map(doc => {
    const titleScore = calculateSimilarity(query, doc.title) * 1.5; // Title lebih penting
    const contentScore = calculateSimilarity(query, doc.content);
    const totalScore = (titleScore + contentScore) / 2;
    
    return {
      ...doc,
      score: totalScore
    };
  });
  
  // Sort by score dan ambil top K
  return scoredDocs
    .sort((a, b) => b.score - a.score)
    .slice(0, topK)
    .filter(doc => doc.score > 0);
}

/**
 * Build context dari retrieved documents
 */
export function buildContext(retrievedDocs) {
  if (retrievedDocs.length === 0) {
    return '';
  }
  
  let context = 'Konteks relevan dari Guidebook Draft 1.txt:\n\n';
  
  retrievedDocs.forEach((doc, index) => {
    context += `📌 ${doc.title}\n`;
    context += `${doc.content}\n\n`;
  });
  
  return context;
}

/**
 * Augment prompt untuk TEKKOM/HIMATEKKOM (dengan RAG)
 */
export function augmentPromptWithRAG(userQuery, retrievedDocs) {
  const context = buildContext(retrievedDocs);
  
  // Jika ada context dari knowledge base
  if (context.length > 0) {
    const systemPrompt = `Kamu adalah chatbot hybrid untuk Departemen Teknik Komputer ITS.

UNTUK PERTANYAAN TERKAIT TEKNIK KOMPUTER ITS:
Gunakan HANYA informasi berikut:

${context}

INSTRUKSI:
- Jawab berdasarkan informasi di atas
- Jika informasi tidak ada: "Informasi tersebut tidak tersedia di pedoman, silakan hubungi pihak departemen."
- Format ringkas dan terstruktur
- Jangan mengarang data internal`;

    return {
      systemPrompt,
      userQuery,
      mode: 'RAG'
    };
  }
  
  // Jika tidak ada context, gunakan prompt default
  const systemPrompt = `Kamu adalah chatbot untuk Departemen Teknik Komputer ITS.

UNTUK PERTANYAAN TERKAIT TEKNIK KOMPUTER ITS:
Jika informasi tidak tersedia di pedoman, jawab: "Informasi tersebut tidak tersedia di pedoman, silakan hubungi pihak departemen."`;

  return {
    systemPrompt,
    userQuery,
    mode: 'RAG_NO_RESULTS'
  };
}

/**
 * Augment prompt untuk PERTANYAAN UMUM (Qwen General)
 */
export function augmentPromptGeneral(userQuery) {
  const systemPrompt = `Kamu adalah chatbot Qwen yang dapat menjawab pertanyaan umum.

- Menjawab tentang pengetahuan umum, sains, teknologi, coding, tugas kuliah.
- Jika pertanyaan terkait Teknik Komputer ITS, saran: "Pertanyaan ini mungkin lebih cocok ditanyakan ke helpdesk TEKKOM."
- Gunakan gaya casual dan informatif.`;

  return {
    systemPrompt,
    userQuery,
    mode: 'GENERAL'
  };
}

/**
 * Format respons dengan metadata
 */
export function formatResponse(answer, sources) {
  let response = answer;
  
  if (sources && sources.length > 0) {
    response += '\n\n---\n';
    response += '📚 Sumber informasi:\n';
    sources.forEach((source, index) => {
      response += `${index + 1}. ${source.title}\n`;
    });
  }
  
  return response;
}

/**
 * 🚀 MAIN RAG PIPELINE DENGAN ROUTING OTOMATIS
 * Melakukan: Detection → Retrieval → Indexing → Augmentation → Generation
 */
export function ragPipeline(userQuery) {
  const pipelineStartTime = Date.now();
  
  console.log('🤔 Mendeteksi jenis pertanyaan...');
  
  // STEP 1: Deteksi routing
  const isTekkkomQ = isTekkkomRelated(userQuery);
  console.log(`🔀 Mode: ${isTekkkomQ ? '🟣 TEKKOM/HIMATEKKOM (RAG)' : '🔵 GENERAL (Qwen)'}`);
  
  if (isTekkkomQ) {
    // STEP 2A: Untuk pertanyaan TEKKOM - Retrieve dari knowledge base
    console.log('📚 Mengambil dokumen relevan dari Knowledge Base...');
    const retrievedDocs = retrieveDocuments(userQuery, 3);
    
    if (retrievedDocs.length > 0) {
      console.log(`✅ Ditemukan ${retrievedDocs.length} dokumen relevan`);
      console.log(`📌 Dokumen: ${retrievedDocs.map(d => d.title).join(', ')}`);
    } else {
      console.log('⚠️ Tidak ada dokumen relevan ditemukan');
    }
    
    // STEP 3A: Augment dengan RAG
    const augmentedPrompt = augmentPromptWithRAG(userQuery, retrievedDocs);
    
    const pipelineTime = Date.now() - pipelineStartTime;
    logMetrics(augmentedPrompt.mode, retrievedDocs.length, pipelineTime, userQuery);
    
    return {
      systemPrompt: augmentedPrompt.systemPrompt,
      userQuery: augmentedPrompt.userQuery,
      sources: retrievedDocs,
      mode: augmentedPrompt.mode
    };
  } else {
    // STEP 2B: Untuk pertanyaan umum - Gunakan Qwen general
    console.log('🌐 Menggunakan Qwen General Knowledge');
    
    // STEP 3B: Augment untuk general
    const augmentedPrompt = augmentPromptGeneral(userQuery);
    
    const pipelineTime = Date.now() - pipelineStartTime;
    logMetrics(augmentedPrompt.mode, 0, pipelineTime, userQuery);
    
    return {
      systemPrompt: augmentedPrompt.systemPrompt,
      userQuery: augmentedPrompt.userQuery,
      sources: [],
      mode: augmentedPrompt.mode
    };
  }
}

export default {
  isTekkkomRelated,
  retrieveDocuments,
  buildContext,
  augmentPromptWithRAG,
  augmentPromptGeneral,
  formatResponse,
  ragPipeline
};
