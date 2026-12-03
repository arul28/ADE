// Tests never load a real-data preview snapshot. The generated one is local
// and gitignored (tens of MB when it exists); importing it would make a test
// depend on whether this checkout has one.
export default null;
