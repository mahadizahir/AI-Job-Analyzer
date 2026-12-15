import { demoRequest } from "./demo";

export const demo = import.meta.env.MODE === "demo";
export const request = import.meta.env.MODE === "demo" ? demoRequest : (...args) => fetch(...args);
