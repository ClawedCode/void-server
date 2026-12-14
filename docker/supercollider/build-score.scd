// Runs a track's SuperCollider code and writes the Score it ends with as a binary OSC file for scsynth -N.
// sclang build-score.scd <piece.scd> <score.osc> <durationSec> <seed> <sampleRate> <channels>
// Reports on stdout with one "VOID-EVENT|<kind>|..." line each (docs/MEDIA.md, SuperCollider):
//   syntax                      the code did not compile (sclang's error text, with its line, comes just before)
//   error|<message>             the code failed, or did not end with something that can be rendered
//   warning|<code>|<message>    a problem that did not stop the render
//   score|<entries>             the score was written
// Exits 0 when the score was written, 1 otherwise.
var args = thisProcess.argv;
var piecePath = args[0], scorePath = args[1], duration = args[2].asFloat, seed = args[3].asInteger;
var preroll = 64 / args[4].asInteger; // one block at scsynth's default block size
var emit = { |kind ... fields|
	("VOID-EVENT|" ++ kind ++ fields.collect({ |f| "|" ++ f.asString.replace("\n", " ").replace("|", "/") }).join).postln;
};
var describe = { |err| (err.tryPerform(\errorString) ?? { err.asString }).asString.replace("ERROR: ", "") };
// [fn.value, nil], or [nil, the error's text]
var attempt = { |fn| var failure = nil, value = try { fn.value } { |err| failure = describe.(err); nil }; [value, failure] };

// Anything the steps below did not expect still ends the process (an uncaught error would leave sclang running)
var written = try { block { |done|
	var fail = { |message| emit.(\error, message); done.value(false) };
	var code = File.readAllString(piecePath);
	var fn = code.compile;
	var before, outcome, result, score, entries, kept, dropped, defs;
	var checkEntries = { |list|
		list.do { |entry, i|
			if(entry.isKindOf(SequenceableCollection).not or: { entry.size < 2 } or: { entry[0].isNumber.not }) {
				fail.("Score entry " ++ (i + 1) ++ " is not [time, [command, ...]]: " ++ entry.asCompileString.keep(80))
			};
			if(entry[0] < 0 or: { entry[0].isNaN }) {
				fail.("Score entry " ++ (i + 1) ++ " starts at " ++ entry[0] ++ " s: times start at 0")
			}
		}
	};
	if(fn.isNil) { emit.(\syntax); done.value(false) };

	// The SynthDefs the code adds (new names or new objects) go to scsynth at time 0, with \default for Pbinds
	before = SynthDescLib.global.synthDescs.copy;
	thisThread.randSeed = seed;
	~duration = duration;
	~sampleRate = args[4].asInteger;
	~channels = args[5].asInteger;

	outcome = attempt.(fn);
	if(outcome[1].notNil) { fail.(outcome[1]) };
	result = outcome[0];

	score = case
		{ result.isKindOf(Score) } { result }
		{ result.isKindOf(Pattern) } {
			outcome = attempt.({ result.asScore(duration) });
			if(outcome[1].notNil) { fail.("Turning the Pattern into a Score failed: " ++ outcome[1]) };
			outcome[0]
		}
		{ result.isKindOf(SequenceableCollection) } {
			checkEntries.(result);
			outcome = attempt.({ Score(result) });
			if(outcome[1].notNil) { fail.("The Array is not a list of [time, [command, ...]] entries: " ++ outcome[1]) };
			outcome[0]
		}
		{ fail.("The code must end with a Score, an Array of [time, [command, ...]] entries or a Pattern (it ended with " ++ result.class.name ++ ")") };

	entries = score.score.asArray;
	checkEntries.(entries);
	kept = entries.select { |entry| entry[0] <= duration };
	dropped = entries.size - kept.size;
	if(dropped > 0) {
		emit.(\warning, 'events-after-end', if(dropped == 1) { "1 score entry starts" } { dropped.asString ++ " score entries start" }
			++ " after the end of the render (" ++ duration ++ " s) and " ++ if(dropped == 1) { "was" } { "were" } ++ " left out")
	};

	defs = SynthDescLib.global.synthDescs.select { |desc, name| before[name] !== desc }.values.collect(_.def);
	SynthDescLib.global.synthDescs[\default] !? { |desc| defs = defs.add(desc.def) };
	// scsynth seeds its random generators from the clock. A first synth reseeds the one every synth uses
	// during a one-block preroll, before the piece starts, so noise repeats from render to render; the
	// server drops the preroll's PREROLL_FRAMES (64, one block) from the audio.
	defs = defs.add(SynthDef(\void_seed, { RandSeed.kr(1, seed); Line.kr(0, 0, 0, doneAction: 2) }));
	// Score.new would add a second default group: the entries are set directly, in a stable time order
	score = Score.new;
	score.score = [
		[0.0] ++ defs.collect { |def| [\d_recv, def.asBytes] },
		[0.0, [\s_new, \void_seed, -1, 0, 0]]
	] ++ kept.sort { |a, b| a[0] <= b[0] }.collect { |entry| [entry[0] + preroll] ++ entry.drop(1) }
	++ [[duration + preroll, [\c_set, 0, 0]]];

	outcome = attempt.({ score.writeOSCFile(scorePath) });
	if(outcome[1].notNil) { fail.("The score could not be written as OSC: " ++ outcome[1]) };
	emit.(\score, kept.size);
	true
} } { |err| emit.(\error, describe.(err)); false };
(if(written) { 0 } { 1 }).exit;
