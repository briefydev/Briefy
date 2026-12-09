// The fixture app the phone gate drives (E99, `build.ts` builds it once): five screens under one tab bar, each one thing the driver must
// handle — a list fed by a two-field form (the known-shape flow), a button that moves and renames the screen
// (the ladder), a canvas with no named element (the eye), a button that crashes the app (the crash fact), and
// an alert (the dialog fact). No navigation library: the tab is state, so the tree is what the screens say.
import { useState } from 'react';
import { Alert, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';

const TABS = ['Home', 'Add', 'Moved', 'Canvas', 'Crash'];

const Home = ({ rows }) => (
  <View style={styles.screen}>
    <Text accessibilityRole="header" style={styles.heading}>Home</Text>
    {rows.length === 0 ? <Text>No rows yet</Text> : rows.map((r, i) => <Text key={i} style={styles.row}>{`${r.name} — ${r.note}`}</Text>)}
    <Pressable accessibilityRole="button" style={styles.button} onPress={() => Alert.alert('Heads up', 'Rows are kept until the app closes')}><Text style={styles.label}>Alert</Text></Pressable>
  </View>
);

const Add = ({ onSave }) => {
  const [name, setName] = useState('');
  const [note, setNote] = useState('');
  return (
    <View style={styles.screen}>
      <Text accessibilityRole="header" style={styles.heading}>Add</Text>
      <TextInput accessibilityLabel="Name" placeholder="Name" value={name} onChangeText={setName} style={styles.field} />
      <TextInput accessibilityLabel="Note" placeholder="Note" value={note} onChangeText={setNote} style={styles.field} />
      <Pressable accessibilityRole="button" style={styles.button} onPress={() => { if (name !== '') onSave({ name, note }); setName(''); setNote(''); }}><Text style={styles.label}>Save</Text></Pressable>
    </View>
  );
};

/** Start moves Continue to the top and renames the screen: the ref the plan carried is stale, its words are not. */
const Moved = () => {
  const [started, setStarted] = useState(0);
  const [continued, setContinued] = useState(0);
  const start = <Pressable key="start" accessibilityRole="button" style={styles.button} onPress={() => setStarted((n) => n + 1)}><Text style={styles.label}>Start</Text></Pressable>;
  const cont = <Pressable key="continue" accessibilityRole="button" style={styles.button} onPress={() => setContinued((n) => n + 1)}><Text style={styles.label}>Continue</Text></Pressable>;
  return (
    <View style={styles.screen}>
      <Text accessibilityRole="header" style={styles.heading}>{started > 0 ? 'Moved · started' : 'Moved'}</Text>
      {started > 0 ? [cont, start] : [start, cont]}
      <Text>{`starts ${started} · continues ${continued}`}</Text>
      {continued > 0 ? <Text>Done</Text> : null}
    </View>
  );
};

/** Nothing named until the shape is tapped: the tree is empty, the eye is the only way to the shape. */
const Canvas = ({ onBack }) => {
  const [tapped, setTapped] = useState(false);
  if (tapped) {
    return (
      <View style={styles.screen}>
        <Text accessibilityRole="header" style={styles.heading}>Canvas tapped</Text>
        <Pressable accessibilityRole="button" style={styles.button} onPress={onBack}><Text style={styles.label}>Back</Text></Pressable>
      </View>
    );
  }
  return (
    <View style={styles.canvas} accessible={false} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
      <Pressable style={styles.shape} onPress={() => setTapped(true)} />
    </View>
  );
};

const Crash = () => (
  <View style={styles.screen}>
    <Text accessibilityRole="header" style={styles.heading}>Crash</Text>
    <Pressable accessibilityRole="button" style={styles.button} onPress={() => { throw new Error('boom: the fixture crashed on purpose'); }}><Text style={styles.label}>Crash now</Text></Pressable>
  </View>
);

export default function App() {
  const [tab, setTab] = useState('Home');
  const [rows, setRows] = useState([]);
  const save = (row) => { setRows((r) => [...r, row]); setTab('Home'); };
  const canvasOpen = tab === 'Canvas';
  return (
    <View style={styles.app}>
      <View style={styles.body}>
        {tab === 'Home' ? <Home rows={rows} /> : null}
        {tab === 'Add' ? <Add onSave={save} /> : null}
        {tab === 'Moved' ? <Moved /> : null}
        {canvasOpen ? <Canvas onBack={() => setTab('Home')} /> : null}
        {tab === 'Crash' ? <Crash /> : null}
      </View>
      {canvasOpen ? null : (
        <View style={styles.bar} accessibilityRole="tablist">
          {TABS.map((t) => (
            <Pressable key={t} accessibilityRole="tab" accessibilityState={{ selected: tab === t }} style={styles.tab} onPress={() => setTab(t)}><Text style={tab === t ? styles.tabOn : styles.tabOff}>{t}</Text></Pressable>
          ))}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  app: { flex: 1, backgroundColor: '#fff', paddingTop: 60 },
  body: { flex: 1 },
  screen: { flex: 1, padding: 24, gap: 12 },
  heading: { fontSize: 28, fontWeight: '700' },
  row: { fontSize: 18 },
  field: { borderWidth: 1, borderColor: '#999', borderRadius: 6, padding: 10, fontSize: 18 },
  button: { backgroundColor: '#2f6fed', padding: 14, borderRadius: 8, alignItems: 'center' },
  label: { color: '#fff', fontSize: 18 },
  canvas: { flex: 1, backgroundColor: '#f3e9d2', alignItems: 'center', justifyContent: 'center' },
  shape: { width: 160, height: 160, borderRadius: 80, backgroundColor: '#d97757' },
  bar: { flexDirection: 'row', borderTopWidth: 1, borderColor: '#ddd', paddingBottom: 24 },
  tab: { flex: 1, alignItems: 'center', paddingVertical: 12 },
  tabOn: { fontWeight: '700', color: '#2f6fed' },
  tabOff: { color: '#555' },
});
