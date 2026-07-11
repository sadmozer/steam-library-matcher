import "@mantine/core/styles.css";
import React from "react";
import ReactDOM from "react-dom/client";
import { MantineProvider, createTheme } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter } from "react-router-dom";
import App from "./App";

const theme = createTheme({ primaryColor: "blue", colors: { dark: ["#c5d3e5", "#aabed4", "#829bb7", "#5c7796", "#415d7c", "#2b465f", "#1b334a", "#12263a", "#0d1b2a", "#091421"] } });
const client = new QueryClient({ defaultOptions: { queries: { staleTime: 60_000, retry: 1 } } });
window.addEventListener("error", (event) => console.error("[app] Uncaught error", event.error ?? event.message));
window.addEventListener("unhandledrejection", (event) => console.error("[app] Unhandled promise rejection", event.reason));
ReactDOM.createRoot(document.getElementById("root")).render(<BrowserRouter><QueryClientProvider client={client}><MantineProvider theme={theme} defaultColorScheme="dark"><App /></MantineProvider></QueryClientProvider></BrowserRouter>);
