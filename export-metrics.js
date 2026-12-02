#!/usr/bin/env node
/**
 * METRICS EXPORTER
 * 
 * Script untuk mengekspor metrics dari server ke file untuk laporan penelitian
 * Usage: node export-metrics.js
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import axios from 'axios';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const METRICS_URL = 'http://localhost:5000/api/metrics';
const REPORT_DIR = path.join(__dirname, 'reports');
const TIMESTAMP = new Date().toISOString().replace(/[:.]/g, '-').slice(0, -5);
const REPORT_FILE = path.join(REPORT_DIR, `metrics-report-${TIMESTAMP}.json`);
const REPORT_CSV = path.join(REPORT_DIR, `metrics-report-${TIMESTAMP}.csv`);

// Buat directory reports jika belum ada
if (!fs.existsSync(REPORT_DIR)) {
  fs.mkdirSync(REPORT_DIR, { recursive: true });
}

/**
 * Fetch metrics dari server
 */
async function fetchMetrics() {
  try {
    console.log('📡 Mengambil metrics dari server...');
    const response = await axios.get(METRICS_URL);
    return response.data;
  } catch (error) {
    console.error('❌ Gagal connect ke server. Pastikan server berjalan di localhost:5000');
    process.exit(1);
  }
}

/**
 * Export ke JSON
 */
function exportToJSON(metricsData) {
  const report = {
    exportDate: new Date().toISOString(),
    systemInfo: {
      platform: process.platform,
      nodeVersion: process.version,
      timestamp: new Date()
    },
    ...metricsData
  };
  
  fs.writeFileSync(REPORT_FILE, JSON.stringify(report, null, 2));
  console.log(`✅ JSON Report: ${REPORT_FILE}`);
  return report;
}

/**
 * Export ke CSV (untuk analisis di Excel/Sheets)
 */
function exportToCSV(metricsData) {
  let csv = 'Metric Name,Value,Unit\n';
  
  const metrics = metricsData.metrics;
  csv += `Total Queries,${metrics.totalQueries},count\n`;
  csv += `TEKKOM Queries,${metrics.tekkomQueries},count\n`;
  csv += `General Queries,${metrics.generalQueries},count\n`;
  csv += `Successful Retrievals,${metrics.successfulRetrievals},count\n`;
  csv += `Failed Retrievals,${metrics.failedRetrievals},count\n`;
  csv += `Average Response Time,${metrics.averageResponseTime},ms\n`;
  csv += `TEKKOM Percentage,${metricsData.analysis.tekkomPercentage},percent\n`;
  csv += `Retrieval Success Rate,${metricsData.analysis.retrievalSuccessRate},percent\n`;
  
  csv += '\n\nQuery History:\n';
  csv += 'Timestamp,Query,Mode,Docs Found,Response Time (ms)\n';
  
  metrics.queryHistory.forEach(query => {
    csv += `"${query.timestamp}","${query.query}","${query.mode}",${query.docsFound},${query.responseTime}\n`;
  });
  
  fs.writeFileSync(REPORT_CSV, csv);
  console.log(`✅ CSV Report: ${REPORT_CSV}`);
}

/**
 * Generate summary report
 */
function generateSummaryReport(metricsData) {
  const metrics = metricsData.metrics;
  const analysis = metricsData.analysis;
  
  const summary = `
╔════════════════════════════════════════════════════════════╗
║          CHATBOT TEKKOM - METRICS SUMMARY REPORT           ║
╚════════════════════════════════════════════════════════════╝

📊 OVERVIEW
═══════════════════════════════════════════════════════════

Total Queries Processed:        ${metrics.totalQueries}
  ├─ TEKKOM Queries:            ${metrics.tekkomQueries} (${analysis.tekkomPercentage})
  └─ General Queries:           ${metrics.generalQueries}

Retrieval Performance:
  ├─ Successful:                ${metrics.successfulRetrievals}
  ├─ Failed:                    ${metrics.failedRetrievals}
  └─ Success Rate:              ${analysis.retrievalSuccessRate}

Response Time:
  └─ Average:                   ${analysis.averageResponseTime}

═══════════════════════════════════════════════════════════

📈 DETAILED BREAKDOWN

TEKKOM Mode Performance:
  • Query Mode Distribution: ${analysis.tekkomPercentage} dari total
  • Success Rate: ${analysis.retrievalSuccessRate}
  • Rata-rata Response: ${analysis.averageResponseTime}

General Mode Performance:
  • Query Count: ${metrics.generalQueries}
  • Percentage: ${((metrics.generalQueries / metrics.totalQueries) * 100).toFixed(2)}%

═══════════════════════════════════════════════════════════

🔍 RECENT QUERIES (Last 10)

${metrics.queryHistory.slice(-10).map((q, i) => `
${i + 1}. Query: "${q.query}"
   Mode: ${q.mode} | Docs: ${q.docsFound} | Time: ${q.responseTime}ms
   Time: ${new Date(q.timestamp).toLocaleString()}`).join('')}

═══════════════════════════════════════════════════════════

💡 KEY INSIGHTS

✅ Strengths:
${analysis.retrievalSuccessRate > 90 ? '  • Retrieval accuracy tinggi (>90%)' : '  • Retrieval accuracy perlu ditingkatkan'}
${analysis.tekkomPercentage > 50 ? '  • System banyak digunakan untuk TEKKOM queries' : '  • Routing system berfungsi well-balanced'}

⚠️  Areas for Improvement:
${analysis.retrievalSuccessRate < 90 ? '  • Improve retrieval success rate' : '  • Maintain current retrieval performance'}
${parseFloat(analysis.averageResponseTime) > 3000 ? '  • Optimize response time' : '  • Response time sudah optimal'}

═══════════════════════════════════════════════════════════

📅 Report Generated: ${new Date().toLocaleString()}
📁 Files Generated:
   • JSON: ${path.basename(REPORT_FILE)}
   • CSV:  ${path.basename(REPORT_CSV)}

═══════════════════════════════════════════════════════════
`;
  
  console.log(summary);
  
  // Save summary to txt
  const summaryFile = path.join(REPORT_DIR, `summary-${TIMESTAMP}.txt`);
  fs.writeFileSync(summaryFile, summary);
  console.log(`✅ Summary Report: ${summaryFile}`);
}

/**
 * Main function
 */
async function main() {
  console.log('\n🚀 Starting Metrics Export...\n');
  
  const metricsData = await fetchMetrics();
  
  if (!metricsData.success) {
    console.error('❌ Failed to get metrics from server');
    process.exit(1);
  }
  
  exportToJSON(metricsData);
  exportToCSV(metricsData);
  generateSummaryReport(metricsData);
  
  console.log(`\n✨ Export selesai! Cek folder: ${REPORT_DIR}\n`);
}

main().catch(error => {
  console.error('❌ Error:', error.message);
  process.exit(1);
});
