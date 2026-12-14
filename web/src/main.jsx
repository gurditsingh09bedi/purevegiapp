import { createRoot } from "react-dom/client";
import App from "./App.jsx";
import "./styles.css";
import { ripple } from "./fx.js";

document.addEventListener("pointerdown", ripple);
createRoot(document.getElementById("root")).render(<App />);
