const norm = (s) => s.toLowerCase().replace(/\s+/g, " ").trim();

const schema = {
  type: "object",
  properties: {
    questions: {
      type: "array",
      items: {
        type: "object",
        properties: {
          question: { type: "string" },
          options: { type: "array", items: { type: "string" }, minItems: 4, maxItems: 4 },
          answer: { type: "integer", minimum: 0, maximum: 3 },
          explanation: { type: "string" },
          evidence: { type: "string" },
        },
        required: ["question", "options", "answer", "explanation", "evidence"],
      },
    },
  },
  required: ["questions"],
};

function validate(questions, context) {
  const seen = new Set();
  return questions.filter((q) => {
    const key = norm(q.question);
    if (seen.has(key)) return false;
    seen.add(key);
    if (q.options.length !== 4) return false;
    if (new Set(q.options.map(norm)).size !== 4) return false;
    if (!(q.answer >= 0 && q.answer <= 3)) return false;
    return norm(context).includes(norm(q.evidence)); // kutipan harus ada di materi
  });
}

async function callLLM({ messages, ollamaApi, model }) {
  if (process.env.GROQ_API_KEY) {
    const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${process.env.GROQ_API_KEY}`,
      },
      body: JSON.stringify({
        model: process.env.GROQ_MODEL || "llama-3.3-70b-versatile",
        temperature: 0.3,
        response_format: { type: "json_object" },
        messages,
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error?.message || "Groq error");
    return data.choices[0].message.content;
  }

  const res = await fetch(`${ollamaApi}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model, stream: false, format: schema,
      options: { temperature: 0.3, num_ctx: 4096 },
      messages,
    }),
  });
  const data = await res.json();
  return data.message.content;
}

export async function generateQuiz({ topic, count = 5, difficulty = "medium", language = "id", contexts = [], ollamaApi, model }) {
  if (!contexts.length) throw new Error("Belum ada materi untuk topik ini");
  const context = contexts.map((c, i) => `[${i + 1}] ${c.text ?? c}`).join("\n\n");
  const lang = language === "en" ? "English" : "Bahasa Indonesia";

  let result = [];
  for (let attempt = 0; attempt < 3 && result.length < count; attempt++) {
    const content = await callLLM({
      ollamaApi,
      model,
      messages: [
        {
          role: "system",
          content: `Kamu pembuat kuis pelatihan karyawan perusahaan properti. Buat soal pilihan ganda HANYA dari MATERI. Setiap soal: 4 opsi, 1 jawaban benar, penjelasan singkat, dan "evidence" berupa satu kalimat yang disalin PERSIS dari MATERI. Bahasa: ${lang}. Tingkat: ${difficulty}.
    Balas HANYA dengan JSON valid berformat: {"questions":[{"question":"...","options":["...","...","...","..."],"answer":0,"explanation":"...","evidence":"..."}]} dengan answer berupa index 0-3.`,
        },
        {
          role: "user",
          content: `Topik: ${topic}\nJumlah soal: ${count - result.length}\n\nMATERI:\n${context}`,
        },
      ],
    });
    const parsed = JSON.parse(content);
    result = validate([...result, ...parsed.questions], context);
  }
  return result.slice(0, count);
}