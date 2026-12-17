"! Nova SAP-note service: HTTP handler (ADR-0012 of the ARC-1 fork), contract version 1.
"! DOCUMENTATION SAMPLE — ARC-1 never installs it. Basis creates it in the local package $ZNOVA of
"! the development system and attaches it to one HTTP node (SICF), see docs_page/nova-sap-notes.md.
"!
"!   POST <node>/download        body {"notes":["0002267308",...]}  (1..20 notes, nothing else)
"!   GET  <node>/status?notes=0002267308,0000000012                  (1..20 notes)
"!   GET  <node>/text?note=0002267308
"!
"! Any other path, method, parameter or body shape is refused. The node's own authorization
"! (S_ICF) and the user's SNOTE authorizations still apply.
CLASS zcl_nova_sap_notes_http DEFINITION PUBLIC FINAL CREATE PUBLIC.
  PUBLIC SECTION.
    INTERFACES if_http_extension.
  PRIVATE SECTION.
    CONSTANTS c_service TYPE string VALUE `nova-sap-notes`.
    CONSTANTS c_contract_version TYPE i VALUE 1.
    METHODS reply
      IMPORTING io_server TYPE REF TO if_http_server
                iv_status TYPE i
                ir_data   TYPE REF TO data.
    METHODS refuse
      IMPORTING io_server TYPE REF TO if_http_server
                iv_status TYPE i
                iv_reason TYPE string.
ENDCLASS.


CLASS zcl_nova_sap_notes_http IMPLEMENTATION.

  METHOD if_http_extension~handle_request.
    TYPES: BEGIN OF ty_download_answer,
             service          TYPE string,
             contract_version TYPE i,
             service_package  TYPE devclass,
             results          TYPE zcl_nova_sap_notes=>ty_download_results,
           END OF ty_download_answer,
           BEGIN OF ty_status_answer,
             service          TYPE string,
             contract_version TYPE i,
             service_package  TYPE devclass,
             notes            TYPE zcl_nova_sap_notes=>ty_statuses,
           END OF ty_status_answer,
           BEGIN OF ty_text_answer,
             service          TYPE string,
             contract_version TYPE i,
             service_package  TYPE devclass.
             INCLUDE TYPE zcl_nova_sap_notes=>ty_text.
    TYPES: END OF ty_text_answer.
    DATA ls_text_answer TYPE ty_text_answer.

    if_http_extension~flow_rc = if_http_extension=>co_flow_ok.
    DATA(lo_logic) = NEW zcl_nova_sap_notes( ).
    DATA(lv_reason) = lo_logic->check_environment( ).
    IF lv_reason IS NOT INITIAL.
      refuse( io_server = server iv_status = 409 iv_reason = lv_reason ).
      RETURN.
    ENDIF.

    DATA(lv_method) = to_upper( server->request->get_header_field( '~request_method' ) ).
    DATA(lv_path) = to_lower( server->request->get_header_field( '~path_info' ) ).

    CASE |{ lv_method } { lv_path }|.
      WHEN `POST /download`.
        " CSRF barrier: a cross-site browser "simple" request can carry neither this content type nor
        " a custom header. The extension always sends both.
        IF to_lower( server->request->get_header_field( 'content-type' ) ) NS `application/json`
            OR server->request->get_header_field( 'x-nova-request-id' ) IS INITIAL.
          refuse( io_server = server iv_status = 415
                  iv_reason = `expected Content-Type application/json and X-Nova-Request-Id` ).
          RETURN.
        ENDIF.
        DATA(lt_notes) = zcl_nova_sap_notes=>parse_download_request( server->request->get_cdata( ) ).
        IF lt_notes IS INITIAL.
          refuse( io_server = server iv_status = 400
                  iv_reason = `expected exactly {"notes":[1 to 20 ten-digit note numbers]}` ).
          RETURN.
        ENDIF.
        DATA(ls_download) = VALUE ty_download_answer( service = c_service contract_version = c_contract_version
                                                      service_package = lo_logic->mv_service_package
                                                      results = lo_logic->schedule_downloads( lt_notes ) ).
        reply( io_server = server iv_status = 200 ir_data = REF #( ls_download ) ).

      WHEN `GET /status`.
        lt_notes = zcl_nova_sap_notes=>parse_note_list( server->request->get_form_field( 'notes' ) ).
        IF lt_notes IS INITIAL.
          refuse( io_server = server iv_status = 400 iv_reason = `expected notes=<1 to 20 ten-digit numbers>` ).
          RETURN.
        ENDIF.
        DATA(ls_status) = VALUE ty_status_answer( service = c_service contract_version = c_contract_version
                                                  service_package = lo_logic->mv_service_package
                                                  notes = lo_logic->read_status( lt_notes ) ).
        reply( io_server = server iv_status = 200 ir_data = REF #( ls_status ) ).

      WHEN `GET /text`.
        lt_notes = zcl_nova_sap_notes=>parse_note_list( server->request->get_form_field( 'note' ) ).
        IF lines( lt_notes ) <> 1.
          refuse( io_server = server iv_status = 400 iv_reason = `expected note=<one ten-digit number>` ).
          RETURN.
        ENDIF.
        DATA(ls_text) = lo_logic->read_text( lt_notes[ 1 ] ).
        IF ls_text-text IS INITIAL.
          refuse( io_server = server iv_status = 404 iv_reason = `note not downloaded or text not readable` ).
          RETURN.
        ENDIF.
        MOVE-CORRESPONDING ls_text TO ls_text_answer.
        ls_text_answer-service = c_service.
        ls_text_answer-contract_version = c_contract_version.
        ls_text_answer-service_package = lo_logic->mv_service_package.
        reply( io_server = server iv_status = 200 ir_data = REF #( ls_text_answer ) ).

      WHEN OTHERS.
        refuse( io_server = server iv_status = 404 iv_reason = `unknown operation` ).
    ENDCASE.
  ENDMETHOD.

  METHOD reply.
    " VERIFY LIVE: /UI2/CL_JSON is present (SAP_UI) on the development system.
    DATA(lv_json) = /ui2/cl_json=>serialize( data        = ir_data
                                              pretty_name = /ui2/cl_json=>pretty_mode-camel_case ).
    io_server->response->set_status( code = iv_status reason = `` ).
    io_server->response->set_header_field( name = 'content-type' value = 'application/json; charset=utf-8' ).
    io_server->response->set_header_field( name = 'cache-control' value = 'no-store' ).
    io_server->response->set_cdata( lv_json ).
  ENDMETHOD.

  METHOD refuse.
    DATA(lv_json) = |\{"service":"{ c_service }","contractVersion":{ c_contract_version },"error":"| &&
                    escape( val = iv_reason format = cl_abap_format=>e_json_string ) && `"}`.
    io_server->response->set_status( code = iv_status reason = `` ).
    io_server->response->set_header_field( name = 'content-type' value = 'application/json; charset=utf-8' ).
    io_server->response->set_cdata( lv_json ).
  ENDMETHOD.

ENDCLASS.
