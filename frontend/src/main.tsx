import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';
import { ConceptComparisonScreen } from './components/ConceptComparisonScreen.tsx';
import { SourceDataScreen } from './components/SourceDataScreen.tsx';
import { useConceptSelection } from './hooks/useConceptSelection.ts';
import { useCashFlows } from './hooks/useCashFlows.ts';
import { useFinancialModels } from './hooks/useFinancialModels.ts';
import { FinancialParametersScreen } from './components/FinancialParametersScreen.tsx';

import { FinancialResultsScreen } from './components/FinancialResultsScreen.tsx';

type Screen = 'inputs' | 'params' | 'results' | 'compare';
const screens: {id:Screen,title:string,subtitle:string}[] = [
 {id:'inputs',title:'Исходные данные',subtitle:'ТЭП концептуального проекта'},
 {id:'params',title:'Финансовые параметры',subtitle:'Строительство, продажи и затраты'},
 {id:'results',title:'Результаты расчёта',subtitle:'Затраты, выручка и финансовая эффективность'},
 {id:'compare',title:'Сравнение концепций',subtitle:'Сопоставление вариантов застройки'},
];
function App(){
 const [active,setActive] = useState<Screen>('inputs');
 const selection = useConceptSelection();
 const financial = useFinancialModels(selection.conceptVariantId);
 const modelId = financial.mode === 'edit' && financial.detailReady && !financial.detailLoading ? financial.selectedId : null;
 const cashFlows = useCashFlows(active === 'results' && !financial.dirty ? modelId : null);
 const canLeave = () => cashFlows.canLeave() && financial.canDiscard();
 const navigate = (screen: Screen) => { if (screen !== active && canLeave()) setActive(screen); };
 const guardedSelection = { ...selection,
  selectProject: (id: string | null) => { if (id !== selection.projectId && canLeave()) selection.selectProject(id); },
  selectConcept: (id: string | null) => { if (id !== selection.conceptVariantId && canLeave()) selection.selectConcept(id); },
 };
 const item=screens.find(s=>s.id===active)!;
 return <div className="min-h-screen bg-slate-50 text-slate-900 lg:flex">
  <aside className="bg-slate-950 text-white lg:min-h-screen lg:w-64 p-6">
   <div className="text-xl font-bold tracking-tight">UrbanSketch<span className="text-sky-400">.pro</span></div>
   <div className="text-sm text-slate-400 mt-1 mb-8">Финансовый модуль · спринт 4</div>
   <nav aria-label="Разделы финансовой модели" className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-1">
     {screens.map((s,i)=><button key={s.id} aria-current={active===s.id?'page':undefined} onClick={()=>navigate(s.id)} className={`px-3 py-3 text-left rounded-lg text-sm ${active===s.id?'bg-sky-600':'bg-slate-800 hover:bg-slate-700'}`}>{i+1}. {s.title}</button>)}
   </nav>
  </aside>
  <main className="mx-auto w-full min-w-0 max-w-6xl p-6 lg:p-10">
   <div className="flex flex-wrap items-center justify-between gap-3"><div><p className="text-sky-700 font-semibold text-xs tracking-widest uppercase">Проект · {selection.selectedProject?.name ?? 'Не выбран'}</p><h1 className="text-3xl font-bold mt-2">{item.title}</h1><p className="text-slate-500 mt-2">{item.subtitle}</p></div>{active!=='compare'&&<span className="text-xs rounded-full bg-amber-100 text-amber-900 px-3 py-2">{active==='inputs'?'Данные проекта':active==='params'?'Финансовые модели':'Серверный расчёт'}</span>}</div>
   {active==='inputs'&&<SourceDataScreen selection={guardedSelection}/>}
   {active==='params'&&<FinancialParametersScreen sourceData={selection.details} financial={financial} projectName={selection.selectedProject?.name ?? null} conceptName={selection.selectedConcept?.name ?? null} onChooseConcept={()=>navigate('inputs')}/>}
   {active==='results'&&<FinancialResultsScreen modelId={modelId} cashFlows={cashFlows} dirty={financial.dirty} projectName={selection.selectedProject?.name??null} conceptName={selection.selectedConcept?.name??null} onEdit={()=>navigate('params')} onReloadModels={financial.reload}/>}
   <ConceptComparisonScreen key={selection.projectId} active={active==='compare'} projectId={selection.projectId}
    projects={selection.projects} onProject={guardedSelection.selectProject} onRetryProjects={selection.retryProjects}
    onParameters={id=>{ if (canLeave()) { if (id !== selection.conceptVariantId) selection.selectConcept(id); setActive('params'); } }}
    onResults={()=>navigate('results')}/>
  </main>
 </div>;
}
createRoot(document.getElementById('root')!).render(<React.StrictMode><App/></React.StrictMode>);
