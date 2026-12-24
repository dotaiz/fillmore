// A job application form built the way current Greenhouse boards are: React
// controlled inputs and react-select dropdowns (class prefix "select"), with
// the form's real state printed at the bottom so the test can check that
// React, not just the DOM, received each value.
import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import Select from "react-select";
import AsyncSelect from "react-select/async";

const names = ["Argentina", "Australia", "Austria", "Belgium", "Brazil", "Bulgaria", "Canada", "Chile", "China", "Colombia", "Croatia", "Cyprus", "Czechia", "Denmark", "Ecuador", "Egypt", "Estonia", "Finland", "France", "Germany", "Ghana", "Greece", "Hungary", "Iceland", "India", "Indonesia", "Ireland", "Israel", "Italy", "Japan", "Jordan", "Kenya", "Latvia", "Lithuania", "Luxembourg", "Malaysia", "Malta", "Mexico", "Morocco", "Netherlands", "New Zealand", "Nigeria", "Norway", "Pakistan", "Panama", "Peru", "Philippines", "Poland", "Portugal", "Qatar", "Romania", "Rwanda", "Saudi Arabia", "Senegal", "Serbia", "Singapore", "Slovakia", "Slovenia", "South Africa", "South Korea", "Spain", "Sri Lanka", "Sweden", "Switzerland", "Taiwan", "Thailand", "Tunisia", "Turkey", "Uganda", "Ukraine", "United Arab Emirates", "United Kingdom", "United Kingdom Overseas Territories", "United States", "Uruguay", "Vietnam"];
const countries = names.map((n, i) => ({ value: n, label: `${n} +${i + 1}` }));
const yesNo = ["Yes", "No"].map((v) => ({ value: v, label: v }));
const genders = ["Male", "Female", "Decline To Self Identify"].map((v) => ({ value: v, label: v }));
const cities = ["London, England, United Kingdom", "Londonderry, Northern Ireland, United Kingdom", "Long Beach, California, United States", "Paris, Ile-de-France, France"];
const tools = ["PostgreSQL", "Kafka", "Kubernetes"];

function Text({ id, label, required, type = "text", state, set, autoComplete }) {
  return (
    <div className="field-wrapper">
      <label id={`${id}-label`} htmlFor={id} className="label">{label}{required && <span aria-hidden="true">*</span>}</label>
      <input id={id} className="input" aria-label={label} aria-required={required ? "true" : "false"} type={type} autoComplete={autoComplete} value={state[id] ?? ""} onChange={(e) => set(id, e.target.value)} />
    </div>
  );
}

function Dropdown({ id, label, required, options, state, set }) {
  return (
    <div className="select">
      <label id={`${id}-label`} htmlFor={id} className="label select__label">{label}{required && <span aria-hidden="true">*</span>}</label>
      <Select inputId={id} instanceId={id} classNamePrefix="select" className="select-shell" options={options} placeholder="Select..." aria-labelledby={`${id}-label`} required={required} aria-required={required ? "true" : "false"} value={options.find((o) => o.value === state[id]) ?? null} onChange={(o) => set(id, o ? o.value : "")} />
    </div>
  );
}

function App() {
  const [state, setState] = useState({ submitted: false, tools: [] });
  const set = (key, value) => setState((s) => ({ ...s, [key]: value }));
  const loadCities = (input) => new Promise((resolve) => setTimeout(() => resolve(cities.filter((c) => c.toLowerCase().includes(input.toLowerCase())).map((c) => ({ value: c, label: c }))), 200));

  return (
    <form id="application-form" onSubmit={(e) => { e.preventDefault(); set("submitted", true); }}>
      <Text id="first_name" label="First Name" required autoComplete="given-name" state={state} set={set} />
      <Text id="last_name" label="Last Name" required autoComplete="family-name" state={state} set={set} />
      <Text id="email" label="Email" required autoComplete="email" state={state} set={set} />
      <fieldset className="phone-input">
        <legend className="visually-hidden">Phone</legend>
        <Dropdown id="country" label="Country" required options={countries} state={state} set={set} />
        <Text id="phone" label="Phone" required type="tel" state={state} set={set} />
      </fieldset>
      <div className="select">
        <label id="location-label" htmlFor="location" className="label select__label">Location (City)</label>
        <AsyncSelect inputId="location" instanceId="location" classNamePrefix="select" className="select-shell" loadOptions={loadCities} placeholder="Start typing..." aria-labelledby="location-label" value={state.location ? { value: state.location, label: state.location } : null} onChange={(o) => set("location", o ? o.value : "")} />
      </div>
      <div className="field-wrapper">
        <div role="group" aria-labelledby="upload-label-resume" aria-required="true" className="file-upload">
          <div id="upload-label-resume" className="label upload-label">Resume/CV<span className="required">*</span></div>
          <button type="button" className="btn">Attach</button>
          <label className="visually-hidden" htmlFor="resume">Attach</label>
          <input id="resume" className="visually-hidden" type="file" accept=".pdf,.doc,.docx" onChange={(e) => { const f = e.target.files[0]; set("resume", f ? { name: f.name, size: f.size, type: f.type } : null); }} />
        </div>
      </div>
      <div className="field-wrapper">
        <div role="group" aria-labelledby="upload-label-cover_letter" aria-required="false" className="file-upload">
          <div id="upload-label-cover_letter" className="label upload-label">Cover Letter</div>
          <label className="visually-hidden" htmlFor="cover_letter">Attach</label>
          <input id="cover_letter" className="visually-hidden" type="file" onChange={(e) => set("cover_letter", e.target.files[0]?.name ?? null)} />
        </div>
      </div>
      <Text id="linkedin" label="LinkedIn Profile" state={state} set={set} />
      <Text id="years" label="Years of professional experience" type="number" state={state} set={set} />
      <Dropdown id="authorized" label="Are you legally authorized to work in the United Kingdom?" required options={yesNo} state={state} set={set} />
      <Dropdown id="sponsorship" label="Will you now or in the future require visa sponsorship?" required options={yesNo} state={state} set={set} />
      <div className="field-wrapper">
        <label id="why-label" htmlFor="why" className="label">Why do you want to work at Example Co?<span aria-hidden="true">*</span></label>
        <textarea id="why" className="input" aria-label="Why do you want to work at Example Co?" aria-required="true" value={state.why ?? ""} onChange={(e) => set("why", e.target.value)} />
      </div>
      <div className="field-wrapper">
        <label htmlFor="degree" className="label">Highest degree</label>
        <select id="degree" value={state.degree ?? ""} onChange={(e) => set("degree", e.target.value)}>
          <option value="">Select...</option>
          <option value="ba">Bachelor's Degree</option>
          <option value="ms">Master's Degree</option>
          <option value="phd">Doctorate</option>
        </select>
      </div>
      <fieldset>
        <legend className="label">Have you worked at Example Co before?<span aria-hidden="true">*</span></legend>
        {yesNo.map((o) => (
          <label key={o.value}><input type="radio" name="worked_before" value={o.value} checked={state.worked_before === o.value} onChange={() => set("worked_before", o.value)} /> {o.label}</label>
        ))}
      </fieldset>
      <fieldset>
        <legend className="label">Which of these have you used in production?</legend>
        {tools.map((t) => (
          <div key={t}><input type="checkbox" id={`tool_${t}`} name="tools[]" checked={state.tools.includes(t)} onChange={(e) => set("tools", e.target.checked ? [...state.tools, t] : state.tools.filter((x) => x !== t))} /><label htmlFor={`tool_${t}`}>{t}</label></div>
        ))}
      </fieldset>
      <label><input type="checkbox" id="consent" required checked={!!state.consent} onChange={(e) => set("consent", e.target.checked)} /> I agree to the privacy policy</label>
      <h2>Voluntary Self-Identification</h2>
      <Dropdown id="gender" label="Gender" options={genders} state={state} set={set} />
      <div><button type="submit" className="btn">Submit application</button></div>
      <pre id="state">{JSON.stringify(state)}</pre>
    </form>
  );
}

createRoot(document.getElementById("root")).render(<App />);
