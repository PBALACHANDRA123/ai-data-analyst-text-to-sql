const input = document.querySelector("#input");
const output = document.querySelector("#result");
const status = document.querySelector("#status");
const run = document.querySelector("#run");
async function loadSample() {
  try {
    const response = await fetch("sample.json");
    if (!response.ok) throw new Error("Sample request failed");
    input.value = JSON.stringify(await response.json(), null, 2);
    status.textContent = "Edit the sample or run it as shown.";
  } catch (error) {
    status.textContent = error.message;
  } finally {
    run.disabled = false;
  }
}
run.addEventListener("click", async () => {
  run.disabled = true;
  output.textContent = "";
  status.textContent = "Running…";
  try {
    JSON.parse(input.value);
    const response = await fetch("/api/run", {
      method: "POST",
      headers: {"Content-Type": "application/json"},
      body: input.value,
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Request failed");
    output.textContent = JSON.stringify(result, null, 2);
    status.textContent = "Analysis complete.";
  } catch (error) {
    status.textContent = error.message;
  } finally {
    run.disabled = false;
  }
});
loadSample();
