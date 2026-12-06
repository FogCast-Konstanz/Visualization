export const LANGUAGES = [
    { label: "Deutsch", code: "de" },
    { label: "English", code: "en" },
];

const backendBaseUrl = (import.meta.env.VITE_BACKEND_BASE_URL ?? "").replace(/\/+$/, "");
export const BACKEND_API_URL = `${backendBaseUrl}/api`;
export const BACKEND_URL = backendBaseUrl;

console.info('Backend-URL: ', BACKEND_URL);
