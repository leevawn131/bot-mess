const path = require("path");

module.exports = {
  apps: [
    {
      name: "botmess",
      script: path.resolve(__dirname, "index.js"),
      cwd: __dirname,
      watch: false
    }
  ]
};
