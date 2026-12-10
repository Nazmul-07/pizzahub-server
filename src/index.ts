
import express from "express";
import cors from "cors";
import dotenv from "dotenv";

dotenv.config();

const app = express();

app.use(
  cors({
    origin: process.env.CLIENT_URL,
    credentials: true,
  })
);

app.use(express.json());

app.get("/", (req, res) => {
  res.send("PizzaHub Server is Running! 🍕");
});

const PORT = process.env.PORT || 5000;

app.listen(PORT, () => {
  console.log(`PizzaHub server running on port ${PORT}`);
});
