const io = require("socket.io-client");
const socket = io("https://limit-war.onrender.com");

socket.on("connect", () => {
  console.log("Connected to server!", socket.id);
  
  socket.emit("room:create", { name: "TestUser" }, (response) => {
    console.log("Room create response:", response);
    process.exit(0);
  });
});

socket.on("connect_error", (err) => {
  console.log("Connection Error:", err.message);
  process.exit(1);
});

setTimeout(() => {
  console.log("Timeout waiting for connection");
  process.exit(1);
}, 10000);
