const fs = require("fs").promises;
const path = require("path");
const {redirect, getDbfData, getCmplData, ensureDirectoryExistence, saveDataToJsonFile} = require("./utilities");
const { readDbf } = require("../utils/dbfTable");


process.on("unhandledRejection", (reason, promise) => {
  console.error("Unhandled Rejection at:", promise, "reason:", reason);
});

process.on("uncaughtException", (err) => {
  if (err.code === "MODULE_NOT_FOUND" && err.message.includes("io")) {
    // Do nothing: Hide this error
    console.log("Suppressed \"Cannot find module 'io'\" error"); // Log the suppression
  } else {
    console.error("--------------", err); // Log other errors
  }
});
  
  const processData = async (dbData) => {
    let data = dbData;
  
    // CR / DR totals per party code, in order of first appearance (one pass over the rows)
    const totals = new Map();
    data.forEach((item) => {
      let t = totals.get(item.C_CODE);
      if (!t) totals.set(item.C_CODE, (t = { cr: 0, dr: 0 }));
      t.cr += item.CR;
      t.dr += item.DR;
    });

    // Array to store results
    const partyResults = [];

    // Calculate results for each party code
    totals.forEach(({ cr, dr }, partycode) => {
      let result = cr - dr;
      if (result < 0) {
        result = Math.abs(result) + " DR";
      } else {
        result = result + " CR";
      }
  
      partyResults.push({ partycode: partycode, result: result });
    });
  
    const results = {
      lastModifiedTime: new Date().toISOString(),
      data: partyResults,
    };
    return results;
  };
  
  const balanceJsonPath = path.join(__dirname, "..", "db", "balance.json");

  async function watchFile() {
    const dbfFilePath = path.join(process.env.DBF_FOLDER_PATH, "data", "CASH.dbf");
    let lastModifiedTime = null;
  
    setInterval(async () => {
      try {
        // if (fs.existsSync(dbfFilePath)) {
        // fs.existsSync equivalent
        try {
          if (fs.access(dbfFilePath)) {
            lastModifiedTime = await fs
              .readFile(balanceJsonPath, "utf8")
              .then((data) => {
                return JSON.parse(data).lastModifiedTime;
              });
          }
        } catch (error) {}
  
        const stats = await fs.stat(dbfFilePath);
        const currentModifiedTime = stats.mtimeMs;
        // console.log('Current Modified Time:', currentModifiedTime);
        // console.log('Last Modified Time:', lastModifiedTime);
        if (!lastModifiedTime || currentModifiedTime > lastModifiedTime) {
          lastModifiedTime = currentModifiedTime;
          console.log("File updated - processing...");
  
          // Ensure the db directory exists before writing
          await fs.mkdir(path.dirname(balanceJsonPath), { recursive: true });

          const dbData = await readDbf("CASH", { fields: ["C_CODE", "CR", "DR"] });
          let results = await processData(dbData);
          results.lastModifiedTime = currentModifiedTime;
          await fs.writeFile(
            balanceJsonPath,
            JSON.stringify(results, null, 2)
          );
  
          console.log("Results updated");
        }
      } catch (error) {
        console.error("Error checking file:", error);
      }
    }, 60 * 1000); // Check every 5 minutes
  }
  
  watchFile();
  
  const dbfDir = path.join(process.env.DBF_FOLDER_PATH, "data");
  const jsonDir = path.join(dbfDir, "json");
  const indexFilePath = path.join(__dirname, "..",  "db", "index.json");
  
  async function convertDbfToJson() {
    try {
      // Create directories if they don't exist
      await fs.mkdir(jsonDir, { recursive: true });
      await fs.mkdir(path.dirname(indexFilePath), { recursive: true });
  
      let index = {};
      try {
        index = JSON.parse(await fs.readFile(indexFilePath, "utf-8")) || {};
      } catch (error) {
        // Index file likely doesn't exist, that's okay
      }
  
      const files = await fs.readdir(dbfDir);
      // filet .dbf / .DBF files
      const dbfFiles = files.filter(
        (file) =>
          path.extname(file).toLowerCase() === ".dbf" ||
          path.extname(file).toLowerCase() === ".DBF"
      );
  
      for (const dbfFile of dbfFiles) {
        const dbfFilePath = path.join(dbfDir, dbfFile);
        const jsonFilePath = path.join(
          jsonDir,
          `${path.basename(path.basename(dbfFile, ".dbf"), ".DBF")}.json`
        );
  
        const fileStats = await fs.stat(dbfFilePath);
        const lastModifiedTime = fileStats.mtimeMs;
  
        if (!index[dbfFile] || index[dbfFile] != lastModifiedTime) {
          console.log(
            `File ${dbfFile} has been modified since last conversion. Processing... :: ${lastModifiedTime} :: ${index[dbfFile]}`
          );
          
          try {
            const dbData = await getDbfData(dbfFilePath);
            await fs.writeFile(jsonFilePath, JSON.stringify(dbData, null, 2));
            index[dbfFile] = lastModifiedTime;
            await fs.writeFile(indexFilePath, JSON.stringify(index, null, 2));
            console.log(`Converted ${dbfFile} to ${path.basename(jsonFilePath)}`);
          } catch (dbfError) {
            // If DBF file is locked or inaccessible, check if JSON file exists
            try {
              await fs.access(jsonFilePath);
              console.warn(`DBF file ${dbfFile} is locked, but JSON file exists. Skipping conversion for now.`);
              // Don't update the index timestamp so we'll try again later
            } catch (jsonError) {
              console.error(`DBF file ${dbfFile} is locked and no JSON backup exists. Error: ${dbfError.message}`);
              // Still don't update the index, so we'll retry later
            }
          }
        }
      }
  
      await fs.writeFile(indexFilePath, JSON.stringify(index, null, 2));
    } catch (error) {
      console.error("Error converting DBF to JSON or handling index:", error);
    }
  }
  
  // DBF -> JSON conversion is switched off: everything reads the DBF files directly
  // (utils/dbfTable.js), so the data/json copies are no longer used or refreshed.
  // convertDbfToJson() is kept only in case a one-off export is ever needed.
  
  async function checkFile(filePath) {
    try {
      await fs.access(filePath);
      const stats = await fs.stat(filePath);
      // Continue with your file processing
    } catch (error) {
      if (error.code === 'ENOENT') {
        console.log(`Warning: File not found: ${filePath}`);
        // Optionally create directories and/or empty file:
        await ensureDirectoryExistence(path.dirname(filePath));
        // For DBF files, you might need a proper DBF structure rather than an empty file
        // await fs.writeFile(filePath, ''); 
      } else {
        console.error(`Error checking file: ${error}`);
      }
    }
  }
  