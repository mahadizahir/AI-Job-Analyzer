export const profiles = {
  "Aina - Data Science.pdf": ["Python", "SQL", "Excel", "TensorFlow", "Pandas"],
  "Wei - Web Development.pdf": ["React", "JavaScript", "CSS", "Git", "TypeScript"],
  "Ravi - Software Engineering.pdf": ["Python", "SQL", "Docker", "Git", "Java"]
};

function createCatalogue() {
  return [
  ["Junior Data Analyst", "Bayu Insights", "Kuala Lumpur", "SQL,Excel,Python,Power BI", "Investigate changes in customer demand.\nBuild weekly sales dashboards for retail partners."],
  ["Frontend Developer Intern", "Rimba Digital", "Penang", "React,JavaScript,CSS,Git", "Create accessible booking forms.\nTest reusable components on mobile devices."],
  ["Machine Learning Intern", "Awan Labs", "Cyberjaya", "Python,TensorFlow,Pandas,Git", "Train a demand forecasting model.\nCompare forecast accuracy across regions."],
  ["Graduate Backend Developer", "Selat Systems", "Johor Bahru", "Python,SQL,Docker,Git", "Design inventory APIs.\nWrite integration tests for stock transfers."],
  ["Business Intelligence Intern", "Meranti Retail", "Penang", "SQL,Excel,Power BI", "Compare weekly store performance.\nPresent findings to regional managers."],
  ["Junior Full Stack Developer", "Kota Works", "Kuala Lumpur", "React,TypeScript,SQL,Git,Docker", "Build a maintenance portal for property managers.\nConnect the dashboard to a ticketing API."],
  ["DevOps Intern", "Laut Cloud", "Petaling Jaya", "Docker,Git,Python,Linux", "Automate cloud deployments.\nMonitor application logs and report outages."],
  ["Senior Data Engineer", "Padi Analytics", "Kuching", "Python,SQL,Spark,Docker", "Maintain data pipelines for crop forecasts.\nMentor junior engineers."],
  ["Graduate UI Developer", "Terra Studio", "Ipoh", "React,CSS,TypeScript,Figma", "Translate design prototypes into responsive pages.\nDocument the component library."],
  ["Java Developer", "Jalur Transit", "Shah Alam", "Java,SQL,Git,Spring", "Develop ticketing services.\nOptimise database queries during peak travel hours."],
  ["Junior AI Engineer", "Bumi Vision", "Kuala Lumpur", "Python,Pandas,TensorFlow,Docker", "Classify satellite imagery.\nReview model errors with field researchers."],
  ["Software Engineering Intern", "Langit Tech", "Johor Bahru", "JavaScript,Java,SQL,Git", "Create school scheduling tools.\nReview code with a mentor."],
  ["Data Science Intern", "Puncak Labs", "Melaka", "Python,Pandas,SQL", "Explore delivery times.\nBuild a model to predict delays."],
  ["Junior Web Developer", "Biru Design", "Penang", "JavaScript,React,Git", "Develop interactive maps.\nImprove keyboard navigation."]
].map(([job_title, company_name, location, skills, work_description], index) => {
  const id = index + 1;
  const posted = new Date(Date.now() - (14 - id) * 86400000).toISOString();
  return {
    id, job_title, company_name, location, skills: skills.split(","), work_description,
    description: (job_title.includes("Intern") ? "Internship" : "Full-time") + " · " + work_description,
    stale: id === 8, last_verified_at: posted,
    postings: [{ id, location, posting_url: "https://example.invalid/" + id,
      posting_source: ["University board", "Company careers", "Job board"][index % 3], source_posted_at: posted }]
  };
});

}

let catalogue;
let jobs = [];
const runs = [];
function run(ingest) {
  const completed = new Date().toISOString();
  const inserted = ingest ? Math.min(runs.length ? 2 : 12, catalogue.length - jobs.length) : 0;
  if (ingest) jobs = catalogue.slice(0, jobs.length + inserted);
  else jobs.forEach(job => Object.assign(job, { stale: false, last_verified_at: completed }));
  runs.unshift({
    id: runs.length + 1, workflow: ingest ? "Job ingestion" : "Job verification",
    status: "SUCCESS", started: new Date(Date.now() - 1000).toISOString(), completed, duration: 1,
    processed: jobs.length, inserted, updated: ingest ? 0 : jobs.length,
    duplicates: ingest ? jobs.length - inserted : 0, invalid: 0, failed_requests: 0,
    summary: { simulated: true, roles: jobs.length }
  });
}

function automation(action) {
  if (action === "ingest" || action === "verify") {
    run(action === "ingest");
    return runs[0];
  }
  if (action === "executions") return runs;
  if (action === "stats") return {
    ingestions: runs.filter(r => r.workflow === "Job ingestion").length, imported: jobs.length,
    total: runs.length, successful: runs.length, failed: 0, partial: 0, average: 1, last: runs[0].completed
  };
  if (action !== "quality") throw Error("Unknown demo action");
  const stale = jobs.filter(j => j.stale).length;
  return {
    percentage: 100, total: jobs.length, valid: jobs.length, invalid: 0, duplicates: 0, missing: 0, expired: 0, stale,
    categories: stale ? { "Needs verification": stale } : {}, checked: new Date().toISOString(),
    records: jobs.slice().reverse().map(({id, job_title, company_name, stale, last_verified_at}) => ({
      id, title: job_title, company: company_name, stale, last_verified_at,
      errors: [], warnings: stale ? ["Needs verification"] : []
    }))
  };
}

function explain(job) {
  const strengths = job.matched_skills.join(", ");
  return {
    explanation: strengths ? `Your sample résumé covers ${strengths}. Show how you used these skills on a project relevant to this task — ${job.work_description.split("\n")[0]}`
      : "This role requires different skills from the sample résumé.",
    what_to_check: job.missing_skills.length ? "Check whether the team offers training in " + job.missing_skills.join(", ") + "."
      : "All listed skills match. Check the experience level and working arrangements."
  };
}

function reply(path, body) {
  if (path === "/jobs") return jobs;
  if (path.startsWith("/automation/")) return automation(path.split("/").pop());
  if (path === "/career-chat") {
    const { question } = JSON.parse(body);
    if (/résumé|resume|cv/i.test(question)) return { answer: "Start with a relevant project. Name the tools you used, describe your contribution and quantify the result when you can." };
    if (/interview/i.test(question)) return { answer: "Prepare a short project walkthrough. Explain one technical choice, a trade-off you considered and how you tested the result." };
    const role = jobs.find(j => j.job_title.toLowerCase().split(" ").some(word => word.length > 3 && question.toLowerCase().includes(word)));
    return { answer: role ? `For ${role.job_title}, focus on ${role.skills.join(", ")}. Try this portfolio exercise — ${role.work_description.split("\n")[0]}` : "Try asking about data analytics, web development, interviews or résumé tips. Analyse a sample résumé to compare specific roles." };
  }
  const detected_skills = profiles[body.get("file").name];
  const type = body.get("job_type");
  const ranked = jobs.filter(j => !type || type === "all" ||
    (type === "entry" ? /Junior|Graduate/ : /Intern/).test(j.job_title))
    .map(job => {
      const matched_skills = job.skills.filter(s => detected_skills.includes(s));
      const missing_skills = job.skills.filter(s => !detected_skills.includes(s));
      return {...job, matched_skills, missing_skills, similarity_score: matched_skills.length / job.skills.length};
    }).sort((a,b) => b.similarity_score - a.similarity_score);
  if (path === "/upload-resume") return { detected_skills, recommended_jobs: ranked.filter(j => j.similarity_score > 0) };
  if (path.endsWith("/explanation")) return explain(ranked.find(j => j.id === Number(path.split("/")[2])));
  if (path !== "/match-chat") throw Error("Unknown demo request");
  const ids = body.getAll("job_ids").map(Number);
  const question = body.get("question");
  const selected = ranked.filter(j => ids.includes(j.id)).slice(0, /compare|two|both/i.test(question) ? 2 : 1);
  return { job_ids: selected.map(j => j.id), answer: selected.map(j =>
    `${j.job_title} (${Math.round(100*j.similarity_score)}% skill overlap). ${/check|missing|learn/i.test(question) ? "" : explain(j).explanation} ${explain(j).what_to_check}`
  ).join("\n\n") };
}

export async function demoRequest(path, options = {}) {
  if (!runs.length) {
    catalogue = createCatalogue();
    run(true);
  }
  if (options.method === "POST") await new Promise(resolve => setTimeout(resolve, 550));
  return Response.json(reply(path, options.body));
}
